import { env as workerEnv } from "cloudflare:workers";
import type { FC } from "hono/jsx";

import type { SessionUser } from "../../auth";
import type { Env } from "../../env";
import type { Locale } from "../../i18n";
import { installCommands } from "../../spaces/machine/routes";
import { Layout } from "../../ui";
import { type Client, clientCommon, clientGuides } from "./client-messages";
import { CopyBox } from "./kelivo";
import { machineSiteMessages } from "./messages";

const env = workerEnv as unknown as Env;

/** machine.*'s /use-cases/<client>: how to use a paired computer from one MCP client. */
export const ClientPage: FC<{ client: Client; locale: Locale; user?: SessionUser | null }> = ({ client, locale, user = null }) => {
  const m = machineSiteMessages[locale];
  const c = clientCommon[locale];
  const p = clientGuides[client][locale];
  const install = installCommands(env, `pair --server ${env.APP_URL}`);
  const mcpUrl = `${env.APP_URL.replace(/\/$/, "")}/mcp`;
  return (
    <Layout locale={locale} title={p.title} description={p.description} path={`/use-cases/${client}`} user={user}>
      <article class="m-article">
        <h1>{p.title}</h1>
        <p class="m-lead">{p.description}</p>
        <h2>{c.setup}</h2>
        <ol>
          <li>
            <strong>{c.pair.title}</strong>
            <p>{c.pair.body}</p>
            <p class="m-os">{m.unix}</p>
            <CopyBox text={install.unix} copy={m.copy} />
            <p class="m-os">{m.windows}</p>
            <CopyBox text={install.windows} copy={m.copy} />
          </li>
          <li>
            <strong>{c.connect}</strong>
            {p.steps.map((step) => (
              <>
                <p>{step.text}</p>
                {step.mcp ? <div class="m-address"><CopyBox text={mcpUrl} copy={m.copy} /></div> : null}
                {step.command ? <div class={step.command.startsWith("{") ? "m-address" : ""}><CopyBox text={step.command.replace("{mcp}", mcpUrl)} copy={m.copy} /></div> : null}
              </>
            ))}
          </li>
          <li>
            <strong>{c.try}</strong>
            <p class="m-ask">{p.ask}</p>
          </li>
        </ol>
        <h2>{c.knowTitle}</h2>
        <ul>{[...p.know, ...c.shared].map((item) => <li>{item}</li>)}</ul>
        <p style="margin-top:28px"><a href={p.docs.url}>{p.docs.label}</a></p>
        <p class="small muted">{c.updated}</p>
      </article>
    </Layout>
  );
};
