import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { eq } from "drizzle-orm";
import * as z from "zod/v4";

import type { Env } from "../env";
import { createDb } from "../db/client";
import { user } from "../db/schema";
import { LOCALES } from "../i18n";
import { formatSpaceTime } from "../lib/time";
import { imageContent } from "../platform/blobs";
import { checkConnection, type McpAuthProps } from "../platform/connections";
import { SpaceError } from "../platform/errors";
import { clientRequestIdSchema, executeTool } from "../platform/executor";
import { hasRole } from "../platform/roles";
import type { Actor, SpaceRecord, SpaceTool, SpaceType } from "../platform/space-type";
import {
  createSpace,
  getActivity,
  listMembers,
  listSpacesForUser,
  loadMemberSpace,
  requireSpaceType,
  resolveSpaceId,
  setDefaultSpace,
} from "../platform/spaces";
import { brandOf } from "../sites";
import { ROOT_SPACE_TYPES, spaceTypes } from "../spaces/registry";

type Target = { space: SpaceRecord; actor: Actor };

type ImageBlock = { type: "image"; data: string; mimeType: string };

const json = (value: unknown, images: ImageBlock[] = []) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value) }, ...images],
});

async function respond(run: () => Promise<unknown>) {
  return respondWithImages(async () => ({ value: await run() }));
}

/** Like respond(), plus image content blocks after the JSON text (see withImages). */
async function respondWithImages(run: () => Promise<{ value: unknown; images?: ImageBlock[] }>) {
  try {
    const { value, images } = await run();
    return json(value, images);
  } catch (error) {
    if (error instanceof SpaceError) return { isError: true, ...json(error.toJSON()) };
    throw error;
  }
}

function instructions(mode: "root" | "space", spaceName?: string) {
  const common =
    `${brandOf("en")}: shared spaces that several people use through their own agents. Everyone reads and writes the same data, so always read before answering questions about the current state, and repeat every write back to the user. Call get_space first to learn who the user is in the space, the local time and how to use the space's tools. get_activity(sinceSeq) shows what changed since you last looked.`;
  return mode === "root"
    ? `${common} This connection covers every space the user belongs to: list_spaces shows them. Space tools are prefixed with the space type (app_call_action). When spaceId is omitted the user's default space for that type is used; if the call fails with space_required, ask the user which space and pass spaceId. create_space makes a new space when the user asks for one. Spaces of some types are not served here: list_spaces gives their own MCP URL, which the user adds as a separate connector to use them.`
    : `${common} This connection is limited to the space "${spaceName}".`;
}

/** Creates a space owned by the connection's user and returns all an agent needs to start using it. */
async function createSpaceForAgent(
  env: Env,
  userId: string,
  input: { type: string; name: string; locale: (typeof LOCALES)[number]; timezone?: string | undefined; displayName?: string | undefined; settings?: Record<string, unknown> | undefined },
) {
  const type = requireSpaceType(input.type);
  const name = input.name.trim();
  const [mine, profile] = await Promise.all([
    listSpacesForUser(env, userId),
    createDb(env).select({ name: user.name, email: user.email }).from(user).where(eq(user.id, userId)).get(),
  ]);
  // An agent that retries after a lost answer must not leave a second space behind.
  const same = mine.find((s) => s.type === type.id && s.role === "owner" && s.name === name);
  if (same) {
    throw new SpaceError("conflict", `The user already owns a ${type.id} space named "${name}". Use it, or pick another name.`, { spaceId: same.id });
  }
  const timezone = input.timezone ?? mine[0]?.timezone;
  if (!timezone) throw new SpaceError("invalid_input", "Ask the user for their time zone and pass it as timezone.");
  const displayName = input.displayName ?? (profile?.name || profile?.email || "Owner").slice(0, 40);
  const id = await createSpace(env, userId, { type: type.id, name, timezone, displayName, locale: input.locale, settings: input.settings ?? {} });
  return {
    space: { id, name, type: type.id, timezone, locale: input.locale },
    you: { displayName, role: "owner" },
    url: `${env.APP_URL.replace(/\/$/, "")}/spaces/${id}`,
    guide: type.agentGuide,
    next: `Pass spaceId "${id}" to this space's tools. They are named ${type.id}_<tool>; if you cannot see them yet, use call_space_tool with the names and schemas below.`,
    tools: type.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: z.toJSONSchema(z.object(tool.input), { io: "input", unrepresentable: "any" }),
    })),
  };
}

export async function handleMcpRequest(
  env: Env,
  request: Request,
  auth: McpAuthProps,
  endpointSpaceId: string | null,
): Promise<Response> {
  const connection = await checkConnection(env, auth);
  if (!connection) {
    return Response.json({ error: { code: "invalid_token", message: "This connection was revoked." } }, { status: 401 });
  }
  const via = auth.clientName;
  const load = (spaceId: string) => loadMemberSpace(env, spaceId, auth.userId, via, auth.connectionId);

  let fixed: Target | null = null;
  if (endpointSpaceId) {
    try {
      fixed = await load(endpointSpaceId);
    } catch (error) {
      if (error instanceof SpaceError) return Response.json(error.toJSON(), { status: 403 });
      throw error;
    }
  }

  const server = new McpServer(
    { name: brandOf("en").toLowerCase().replace(/ /g, "-"), version: "0.0.1" },
    { instructions: instructions(fixed ? "space" : "root", fixed?.space.name) },
  );
  const toolName = (type: SpaceType, tool: SpaceTool) => (fixed ? tool.name : `${type.id}_${tool.name}`);
  const optionalSpaceId = z.string().optional().describe("Target space. Omit to use your default space for this type.");
  const base = env.APP_URL.replace(/\/$/, "");
  const spaceMcpUrl = (spaceId: string) => `${base}/mcp/spaces/${spaceId}`;
  /** On the root endpoint, a space of a type it doesn't serve is refused with the URL that does serve it. */
  const requireRootType = (space: SpaceRecord) => {
    if (fixed || ROOT_SPACE_TYPES.has(space.type)) return;
    throw new SpaceError(
      "forbidden",
      `"${space.name}" is a ${space.type} space, which this connection does not serve. Ask the user to add its own MCP URL as a connector: ${spaceMcpUrl(space.id)}`,
      { spaceId: space.id, mcpUrl: spaceMcpUrl(space.id) },
    );
  };

  /** Resolve the target space: fixed on a space endpoint, else explicit id → default → only match. */
  const target = async (typeId: string | null, spaceId: string | undefined): Promise<Target> => {
    if (fixed) return fixed;
    const found = await load(await resolveSpaceId(env, auth.userId, typeId, spaceId, ROOT_SPACE_TYPES));
    requireRootType(found.space);
    return found;
  };

  // -------------------------------------------------------------------------
  // Platform tools (every space type)
  // -------------------------------------------------------------------------

  if (!fixed) {
    server.registerTool(
      "list_spaces",
      {
        title: "List my spaces",
        description: "Spaces the user belongs to, with their type, the user's role and which one is the default for its type. A space this connection does not serve has its own mcpUrl: the user adds it as a separate connector to use that space.",
        inputSchema: {},
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async () =>
        respond(async () => ({
          spaces: (await listSpacesForUser(env, auth.userId)).map(({ icon: _icon, ...s }) => ({
            ...s,
            typeName: spaceTypes.get(s.type)?.displayName ?? s.type,
            ...(ROOT_SPACE_TYPES.has(s.type) ? {} : { servedHere: false, mcpUrl: spaceMcpUrl(s.id) }),
          })),
        })),
    );

    server.registerTool(
      "set_default_space",
      {
        title: "Set my default space",
        description: "Make a space the user's default for its type, so space tools can omit spaceId. A personal preference; affects only this user.",
        inputSchema: { spaceId: z.string() },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      async ({ spaceId }) =>
        respond(async () => {
          const chosen = await setDefaultSpace(env, auth.userId, spaceId);
          return { defaultSpace: { id: chosen.id, name: chosen.name, type: chosen.type } };
        }),
    );
  }

  /** Runs one of a space type's tools and shapes the answer; used by the typed tools and by call_space_tool. */
  const run = async ({ space, actor }: Target, tool: SpaceTool, input: Record<string, unknown>, clientRequestId: string | undefined) => {
    const outcome = await executeTool(env, space, actor, tool, input, clientRequestId);
    return {
      value: {
        space: { id: space.id, name: space.name },
        ...(outcome.result as object),
        ...(outcome.seq !== undefined ? { seq: outcome.seq } : {}),
        ...(outcome.replayed ? { replayed: true } : {}),
      },
      images: outcome.images?.length ? await imageContent(env, space.id, actor, outcome.images) : [],
    };
  };

  const rootTypes = [...spaceTypes.values()].filter((t) => ROOT_SPACE_TYPES.has(t.id));

  if (!fixed) {
    server.registerTool(
      "create_space",
      {
        title: "Create a space",
        description: `Creates a new space owned by the user and returns its id, web address, guide and tools. Only when the user asks for a new space: check list_spaces for one that already fits first. Types: ${rootTypes.map((t) => `${t.id} (${t.description.en})`).join(" ")}`,
        inputSchema: {
          type: z.enum(rootTypes.map((t) => t.id) as [string, ...string[]]),
          name: z.string().trim().min(1).max(80).describe("What members see, in the user's language."),
          locale: z.enum(LOCALES).describe("Language of the space's activity lines and notifications: the user's language."),
          timezone: z.string().optional().describe('IANA name, e.g. "Asia/Shanghai". Omit to use the one of the user\'s first space.'),
          displayName: z.string().trim().min(1).max(40).optional().describe("The user's name in this space. Omit to use their account name."),
          settings: z.record(z.string(), z.unknown()).optional().describe("Type-specific settings. Omit for the defaults."),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      },
      async (input) => respond(() => createSpaceForAgent(env, auth.userId, input)),
    );

    // Clients read the tool list once, so the tools of a type the user just got are missing until they reconnect.
    server.registerTool(
      "call_space_tool",
      {
        title: "Call a space's tool by name",
        description: `Runs one of these tools by name, for a space whose tools you cannot see yet, such as one create_space just made. ${rootTypes.map((t) => `${t.displayName.en}: ${t.tools.map((tool) => tool.name).join(", ")}.`).join(" ")} It reaches only the user's own spaces of ${rootTypes.length === 1 ? "this type" : "these types"}, with the same role checks; it runs nothing else. Prefer the typed tools when you have them.`,
        inputSchema: {
          spaceId: z.string(),
          tool: z.string().describe("Name without the type prefix, as create_space lists it."),
          args: z.record(z.string(), z.unknown()).optional().describe("The tool's arguments, matching its input schema."),
          clientRequestId: clientRequestIdSchema.optional(),
        },
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      },
      async ({ spaceId, tool: name, args, clientRequestId }) =>
        respondWithImages(async () => {
          const found = await load(spaceId);
          requireRootType(found.space);
          const type = requireSpaceType(found.space.type);
          const tool = type.tools.find((t) => t.name === name || toolName(type, t) === name);
          if (!tool) throw new SpaceError("invalid_input", `${type.id} spaces have no tool "${name}". They have: ${type.tools.map((t) => t.name).join(", ")}.`);
          return run(found, tool, args ?? {}, tool.kind === "read" ? undefined : clientRequestId);
        }),
    );
  }

  server.registerTool(
    "get_space",
    {
      title: "Get space context",
      description: "The space's name, type, time zone and local time, its members, who the user is in it, and a guide to its tools. Call this before using a space.",
      inputSchema: fixed ? {} : { spaceId: optionalSpaceId },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args: { spaceId?: string | undefined }) =>
      respond(async () => {
        const { space, actor } = await target(null, args.spaceId);
        const type = requireSpaceType(space.type);
        const members = await listMembers(env, space.id);
        return {
          space: { id: space.id, name: space.name, type: space.type, timezone: space.timezone, locale: space.locale, settings: space.settings, seq: space.seq },
          localNow: formatSpaceTime(new Date(), space.timezone),
          you: { displayName: actor.displayName, role: actor.role },
          members: members.map((m) => ({ displayName: m.displayName, role: m.role })),
          guide: type.agentGuide,
          tools: type.tools.map((tool) => ({ name: toolName(type, tool), minRole: tool.minRole, allowed: hasRole(actor.role, tool.minRole) })),
        };
      }),
  );

  server.registerTool(
    "get_activity",
    {
      title: "What changed in the space",
      description: "Recent writes by everyone in the space: who did what, when, through which agent. Pass sinceSeq (the cursor from your last call) to get only newer changes.",
      inputSchema: {
        ...(fixed ? {} : { spaceId: optionalSpaceId }),
        sinceSeq: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(200).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args: { spaceId?: string | undefined; sinceSeq?: number | undefined; limit?: number | undefined }) =>
      respond(async () => {
        const { space } = await target(null, args.spaceId);
        const page = await getActivity(env, space.id, {
          ...(args.sinceSeq !== undefined ? { sinceSeq: args.sinceSeq } : {}),
          ...(args.limit !== undefined ? { limit: args.limit } : {}),
        });
        return {
          space: { id: space.id, name: space.name },
          ...page,
          items: page.items.map(({ actorUserId: _omit, at, ...item }) => ({ ...item, at: formatSpaceTime(new Date(at), space.timezone) })),
        };
      }),
  );

  // -------------------------------------------------------------------------
  // Type tools
  // -------------------------------------------------------------------------

  const types = fixed
    ? [requireSpaceType(fixed.space.type)]
    : [...new Set((await listSpacesForUser(env, auth.userId)).map((s) => s.type))]
        .filter((id) => ROOT_SPACE_TYPES.has(id))
        .flatMap((id) => spaceTypes.get(id) ?? []);

  for (const type of types) {
    for (const tool of type.tools) {
      const shape: z.ZodRawShape = {
        ...tool.input,
        ...(fixed ? {} : { spaceId: optionalSpaceId }),
        ...(tool.kind !== "read" ? { clientRequestId: clientRequestIdSchema.optional() } : {}),
      };
      server.registerTool(
        toolName(type, tool),
        {
          title: tool.title,
          description: `${fixed ? "" : `[${type.displayName.en}] `}${tool.description} Requires role ${tool.minRole}.`,
          inputSchema: shape,
          annotations: {
            readOnlyHint: tool.kind === "read",
            destructiveHint: tool.kind !== "read" && Boolean(tool.destructive),
            idempotentHint: tool.kind === "read",
            openWorldHint: tool.kind === "action",
          },
        },
        async (raw: Record<string, unknown>) =>
          respondWithImages(async () => {
            const { spaceId, clientRequestId, ...input } = raw as { spaceId?: string; clientRequestId?: string };
            const found = await target(type.id, spaceId);
            const { space } = found;
            if (space.type !== type.id) {
              throw new SpaceError("invalid_input", `"${space.name}" is a ${space.type} space; ${toolName(type, tool)} works on ${type.id} spaces.`);
            }
            return run(found, tool, input, clientRequestId);
          }),
      );
    }
  }

  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(request);
}
