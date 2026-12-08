import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import * as z from "zod/v4";

import type { Env } from "../env";
import { formatSpaceTime } from "../lib/time";
import { imageContent } from "../platform/blobs";
import { checkConnection, type McpAuthProps } from "../platform/connections";
import { SpaceError } from "../platform/errors";
import { clientRequestIdSchema, executeTool } from "../platform/executor";
import { hasRole } from "../platform/roles";
import type { Actor, SpaceRecord, SpaceTool, SpaceType } from "../platform/space-type";
import {
  getActivity,
  listMembers,
  listSpacesForUser,
  loadMemberSpace,
  requireSpaceType,
  resolveSpaceId,
  setDefaultSpace,
} from "../platform/spaces";
import { spaceTypes } from "../spaces/registry";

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
    "Agent Space: shared spaces that several people use through their own agents. Everyone reads and writes the same data, so always read before answering questions about the current state, and repeat every write back to the user. Call get_space first to learn who the user is in the space, the local time and how to use the space's tools. get_activity(sinceSeq) shows what changed since you last looked.";
  return mode === "root"
    ? `${common} This connection covers every space the user belongs to: list_spaces shows them. Space tools are prefixed with the space type (feeding_log_feed). When spaceId is omitted the user's default space for that type is used; if the call fails with space_required, ask the user which space and pass spaceId.`
    : `${common} This connection is limited to the space "${spaceName}".`;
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
    { name: "agent-space", version: "0.0.1" },
    { instructions: instructions(fixed ? "space" : "root", fixed?.space.name) },
  );
  const toolName = (type: SpaceType, tool: SpaceTool) => (fixed ? tool.name : `${type.id}_${tool.name}`);
  const optionalSpaceId = z.string().optional().describe("Target space. Omit to use your default space for this type.");

  /** Resolve the target space: fixed on a space endpoint, else explicit id → default → only match. */
  const target = async (typeId: string | null, spaceId: string | undefined): Promise<Target> =>
    fixed ?? load(await resolveSpaceId(env, auth.userId, typeId, spaceId));

  // -------------------------------------------------------------------------
  // Platform tools (every space type)
  // -------------------------------------------------------------------------

  if (!fixed) {
    server.registerTool(
      "list_spaces",
      {
        title: "List my spaces",
        description: "Spaces the user belongs to, with their type, the user's role and which one is the default for its type.",
        inputSchema: {},
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async () =>
        respond(async () => ({
          spaces: (await listSpacesForUser(env, auth.userId)).map((s) => ({
            ...s,
            typeName: spaceTypes.get(s.type)?.displayName ?? s.type,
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
    : [...new Set((await listSpacesForUser(env, auth.userId)).map((s) => s.type))].flatMap((id) => spaceTypes.get(id) ?? []);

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
            const { space, actor } = await target(type.id, spaceId);
            if (space.type !== type.id) {
              throw new SpaceError("invalid_input", `"${space.name}" is a ${space.type} space; ${toolName(type, tool)} works on ${type.id} spaces.`);
            }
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
          }),
      );
    }
  }

  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(request);
}
