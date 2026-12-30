import { env as workerEnv } from "cloudflare:workers";
import type { FC } from "hono/jsx";

import type { SessionUser } from "../../auth";
import type { Env } from "../../env";
import type { Locale } from "../../i18n";
import { installCommands } from "../../spaces/machine/routes";
import { Layout } from "../../ui";
import { anyAgentMessages } from "./any-agent-messages";
import { CopyBox } from "./kelivo";
import { machineSiteMessages } from "./messages";

const env = workerEnv as unknown as Env;

/** machine.*'s /add-computer-use-to-any-agent: for agents that support MCP but have no computer use of their own. */
export const AnyAgentPage: FC<{ locale: Locale; user?: SessionUser | null }> = ({ locale, user = null }) => {
  const m = machineSiteMessages[locale];
  const p = anyAgentMessages[locale];
  const install = installCommands(env, `pair --server ${env.APP_URL}`);
  const mcpUrl = `${env.APP_URL.replace(/\/$/, "")}/mcp`;
  return (
    <Layout locale={locale} title={p.title} description={p.lead} path="/add-computer-use-to-any-agent" user={user}>
      <article class="m-article">
        <h1>{p.title}</h1>
        <p class="m-lead">{p.lead}</p>
        <h2>{p.getTitle}</h2>
        <ul>{p.tools.map(([name, does]) => <li><code>{name}</code>: {does}</li>)}</ul>
        <h2>{p.setup}</h2>
        <ol>
          <li>
            <strong>{p.pair.title}</strong>
            <p>{p.pair.body}</p>
            <p class="m-os">{m.unix}</p>
            <CopyBox text={install.unix} copy={m.copy} />
            <p class="m-os">{m.windows}</p>
            <CopyBox text={install.windows} copy={m.copy} />
          </li>
          <li>
            <strong>{p.connect.title}</strong>
            <p>{p.connect.body}</p>
            <div class="m-address"><CopyBox text={mcpUrl} copy={m.copy} /></div>
            <p>{p.connect.claudeCode}</p>
            <CopyBox text={`claude mcp add --transport http machine-space ${mcpUrl}`} copy={m.copy} />
          </li>
        </ol>
        <h2>{p.askTitle}</h2>
        <p class="m-ask">{p.ask}</p>
        <h2>{p.whereTitle}</h2>
        <ul>{p.where.map((item) => <li>{item}</li>)}</ul>
        <h2>{p.knowTitle}</h2>
        <ul>{p.know.map((item) => <li>{item}</li>)}</ul>
        <p class="small muted" style="margin-top:28px">{p.updated}</p>
      </article>
    </Layout>
  );
};
