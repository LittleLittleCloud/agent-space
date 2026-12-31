import { env as workerEnv } from "cloudflare:workers";
import type { FC } from "hono/jsx";

import type { Env } from "../../env";
import type { Locale } from "../../i18n";
import { localizedPath } from "../../seo";
import { installCommands } from "../../spaces/machine/routes";
import { Layout } from "../../ui";
import { Faq } from "../faq";
import { PoweredBy } from "../powered-by";
import { anyAgentMessages } from "./any-agent-messages";
import { CLIENTS, clientGuides } from "./client-messages";
import { COMPARISONS, comparisons } from "./compare-messages";
import { kelivoMessages } from "./kelivo-messages";
import { machineSiteMessages } from "./messages";
import { SoftwareData } from "./software-data";

const env = workerEnv as unknown as Env;

/** machine.*'s front page for signed-out visitors: what it does, as a terminal session, and the install line. */
export const MachineHome: FC<{ locale: Locale }> = ({ locale }) => {
  const m = machineSiteMessages[locale];
  const host = new URL(env.APP_URL).host;
  const install = installCommands(env, `pair --server ${env.APP_URL}`);
  const boxes = [
    { label: m.unix, command: install.unix },
    { label: m.windows, command: install.windows },
  ];
  const guides: [path: string, label: string][] = [
    ["/add-computer-use-to-any-agent", anyAgentMessages[locale].title],
    ...CLIENTS.map((c): [string, string] => [`/use-cases/${c}`, clientGuides[c][locale].title]),
    ["/use-cases/kelivo", kelivoMessages[locale].title],
  ];
  const compares = COMPARISONS.map((id): [string, string] => [`/compare/${id}`, comparisons[id][locale].title]);
  return (
    <Layout locale={locale} title={m.title} description={m.description} path="/">
      <section class="m-hero">
        <div>
          <h1>{m.heading}</h1>
          <p class="m-lead">{m.lead}</p>
          <ul class="m-points">{m.points.map((point) => <li>{point}</li>)}</ul>
          <div class="row" style="gap:12px;margin-top:20px">
            <a class="btn lg" href="/login">{m.cta}</a>
            <a class="btn lg secondary" href={localizedPath("/pricing", locale)}>{m.pricing}</a>
          </div>
        </div>
        <div class="m-window" aria-hidden="true">
          <div class="m-window-bar"><i></i><i></i><i></i><span>studio-mac — zsh</span></div>
          <pre class="m-session">
            <span class="c-dim">$</span> msc pair{"\n"}
            {"  "}<span class="c-dim">{m.demo.pair}:</span> <span class="c-hi">K7QD-29XM</span>{"\n"}
            {"  "}<span class="c-dim">{m.demo.enter}</span> {host}{"\n"}
            <span class="c-ok">✓</span> {m.demo.paired} <span class="c-hi">studio-mac</span> <span class="c-dim">· container · network off</span>{"\n"}
            {"\n"}
            <span class="c-agent">{m.demo.agent} ›</span> {m.demo.ask}{"\n"}
            <span class="c-dim">$</span> npm test{"\n"}
            {"  "}<span class="c-ok">✓</span> 243 passed <span class="c-dim">(37 files, 41s)</span>{"\n"}
            <span class="c-dim">$</span> <span class="p-cursor"></span>
          </pre>
        </div>
      </section>
      <section class="m-install">
        <p class="m-label">{m.install}</p>
        <div class="m-commands">
          {boxes.map((b) => (
            <div>
              <p class="m-os">{b.label}</p>
              <div class="copybox wrap"><code>{b.command}</code><button type="button" class="btn sm" data-copy={b.command}>{m.copy}</button></div>
            </div>
          ))}
        </div>
        <p class="small muted" style="margin:8px 0 0">{m.installHint}</p>
      </section>
      <section class="m-features">
        {m.features.map((f) => (
          <div class="m-feature">
            <code>$ {f.cmd}</code>
            <strong>{f.title}</strong>
            <p>{f.body}</p>
          </div>
        ))}
      </section>
      <section class="m-guides">
        {[{ title: m.guides, links: guides }, { title: m.comparisons, links: compares }].map((group) => (
          <div>
            <h2>{group.title}</h2>
            <ul>{group.links.map(([path, label]) => <li><a href={localizedPath(path, locale)}>{label}</a></li>)}</ul>
          </div>
        ))}
      </section>
      <Faq title={m.faqTitle} items={m.faq} />
      <SoftwareData locale={locale} />
      <PoweredBy />
    </Layout>
  );
};
