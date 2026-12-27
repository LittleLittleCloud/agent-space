import { env as workerEnv } from "cloudflare:workers";
import type { FC } from "hono/jsx";

import type { SessionUser } from "../../auth";
import type { Env } from "../../env";
import type { Locale } from "../../i18n";
import { installCommands } from "../../spaces/machine/routes";
import { Layout } from "../../ui";
import { machineSiteMessages } from "./messages";
import { phoneMessages } from "./phone-messages";

const env = workerEnv as unknown as Env;

const CopyBox: FC<{ text: string; copy: string }> = ({ text, copy }) => (
  <div class="copybox wrap"><code>{text}</code><button type="button" class="btn sm" data-copy={text}>{copy}</button></div>
);

/** machine.*'s /use-cases/phone: coding on a paired computer from an AI app on the phone. */
export const PhoneUseCase: FC<{ locale: Locale; user?: SessionUser | null }> = ({ locale, user = null }) => {
  const m = machineSiteMessages[locale];
  const p = phoneMessages[locale];
  const install = installCommands(env, `pair --server ${env.APP_URL}`);
  return (
    <Layout locale={locale} title={p.title} description={p.lead} user={user}>
      <article class="m-article">
        <h1>{p.title}</h1>
        <p class="m-lead">{p.lead}</p>
        <h2>{p.sceneTitle}</h2>
        <p>{p.scene}</p>
        <div class="m-chat">
          {p.chat.map(([who, text]) => (
            <p class={`m-${who}`}><b>{p[who]} ›</b> {text}</p>
          ))}
        </div>
        <p>{p.after}</p>
        <h2>{p.setup}</h2>
        <ol>
          {p.steps.map((step, i) => (
            <li>
              <strong>{step.title}</strong>
              <p>{step.body}</p>
              {i === 0 ? (
                <>
                  <p class="m-os">{m.unix}</p>
                  <CopyBox text={install.unix} copy={m.copy} />
                  <p class="m-os">{m.windows}</p>
                  <CopyBox text={install.windows} copy={m.copy} />
                </>
              ) : null}
              {step.command ? <CopyBox text={step.command} copy={m.copy} /> : null}
              {step.mcp ? <div class="m-address"><CopyBox text={`${env.APP_URL.replace(/\/$/, "")}/mcp`} copy={m.copy} /></div> : null}
            </li>
          ))}
        </ol>
        <p>{p.kelivo}</p>
        <h2>{p.knowTitle}</h2>
        <ul>{p.know.map((item) => <li>{item}</li>)}</ul>
        <p style="margin-top:28px"><a href={p.moreUrl}>{p.more}</a></p>
      </article>
    </Layout>
  );
};
