import { env as workerEnv } from "cloudflare:workers";

import type { Env } from "../../env";
import { FREE_MACHINE_LIMITS, PRO_LIMITS } from "../../platform/plans";
import { installCommands } from "../../spaces/machine/routes";
import { site } from "..";
import { CLIENTS, clientGuides } from "./client-messages";
import { COMPARISONS, comparisons } from "./compare-messages";
import { machineSiteMessages } from "./messages";

const env = workerEnv as unknown as Env;

/** machine.*'s /llms.txt (llmstxt.org): what AI assistants need to describe Machine Space correctly. */
export function llmsTxt(): string {
  const { origin } = site;
  const install = installCommands(env, `pair --server ${env.APP_URL}`);
  return `# Machine Space

> ${machineSiteMessages.en.description}

Machine Space is a remote MCP server for computers you own. A small program, msc, connects each computer (macOS, Linux or Windows) without opening a port. Agents run commands on it and use a browser and a screen. By default they work in a container with its own desktop and Chrome (needs Docker); in host mode they work on the computer itself, and shell, screen and browser each stay off until someone turns them on at that computer. Computers are shared through a space, with roles, and every command is in its activity log.

## Pair a computer

1. Run the install command on the computer. It shows a pairing code.
   - macOS / Linux: \`${install.unix}\`
   - Windows (PowerShell): \`${install.windows}\`
2. Sign in at ${origin}, add a computer to a space and enter the code.

## Connect an MCP client

Add a remote MCP server (Streamable HTTP) with the URL ${origin}/mcp and sign in with OAuth.

## Pricing

- Free: ${FREE_MACHINE_LIMITS.machines} computers and ${FREE_MACHINE_LIMITS.calls.toLocaleString("en")} commands a month. Computer use and browser use are included; the remote desktop is not.
- Pro: up to ${PRO_LIMITS.machines} computers and the remote desktop. Commands have no monthly limit; they come out of the usage included each month.

## Pages

- [Pricing](${origin}/pricing)
- [Add computer use to any agent](${origin}/add-computer-use-to-any-agent)
${CLIENTS.map((c) => `- [${clientGuides[c].en.title}](${origin}/use-cases/${c})`).join("\n")}
- [Develop on a remote machine with Kelivo](${origin}/use-cases/kelivo)
${COMPARISONS.map((id) => `- [${comparisons[id].en.title}](${origin}/compare/${id})`).join("\n")}
- [Release notes](${origin}/releases)
- [Privacy](${origin}/privacy)
- [Terms](${origin}/terms)
`;
}
