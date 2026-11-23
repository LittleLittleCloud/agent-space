import type { Child, FC } from "hono/jsx";
import { raw } from "hono/html";

import type { SessionUser } from "./auth";
import { LOCALES, type Locale } from "./i18n";
import { clientMessages, messagesFor } from "./i18n/messages";
import type { SpaceSummary } from "./platform/spaces";
import { RELEASES } from "./releases";
import { spaceTypes } from "./spaces/registry";
import { appVersion } from "./version";

const LANGUAGE_NAMES: Record<Locale, string> = { "zh-CN": "中文", en: "English" };

/** Browser strings for this locale: platform ones plus each space type's, under `types.<id>.`. */
function clientStrings(locale: Locale): Record<string, string> {
  const strings: Record<string, string> = { ...clientMessages[locale] };
  for (const type of spaceTypes.values()) {
    for (const [key, value] of Object.entries(type.uiMessages?.[locale] ?? {})) strings[`types.${type.id}.${key}`] = value;
    strings[`types.${type.id}.displayName`] = type.displayName[locale];
  }
  return strings;
}

/** JSON inside <script type="application/json"> must not be able to close the tag. */
const safeJson = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");

type LayoutProps = { locale: Locale; title: string; user?: SessionUser | null; page?: string; children?: Child };

const Layout: FC<LayoutProps> = ({ locale, title, user, page, children }) => {
  const m = messagesFor(locale);
  return (
    <html lang={locale}>
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{`${title} · Agent Space`}</title>
        <link rel="manifest" href="/manifest.webmanifest" />
        <meta name="theme-color" content="#2f6f5e" />
        <link rel="icon" href="/icon.svg" type="image/svg+xml" />
        <link rel="stylesheet" href="/styles.css" />
      </head>
      <body data-page={page ?? ""}>
        <header class="topbar">
          <a class="brand" href={user ? "/spaces" : "/"}>Agent Space</a>
          <nav>
            {user ? (
              <>
                <a href="/spaces">{m.nav.spaces}</a>
                <a href="/settings">{m.nav.settings}</a>
                <button type="button" class="link" data-action="sign-out">{m.nav.signOut}</button>
              </>
            ) : (
              <a href="/login">{m.nav.signIn}</a>
            )}
            <span class="lang" aria-label={m.nav.language}>
              {LOCALES.map((l) =>
                l === locale ? <strong>{LANGUAGE_NAMES[l]}</strong> : <a href={`/locale/${l}`} hreflang={l} lang={l}>{LANGUAGE_NAMES[l]}</a>,
              )}
            </span>
          </nav>
        </header>
        <main>{children}</main>
        <footer class="site-footer">
          <span>Agent Space <span class="version" data-version={appVersion()}>{appVersion()}</span></span>
          <a href="/releases">{m.footer.releaseNotes}</a>
        </footer>
        <script type="application/json" id="i18n">{raw(safeJson({ locale, strings: clientStrings(locale) }))}</script>
        <script type="module" src="/app.js"></script>
      </body>
    </html>
  );
};

export const HomePage: FC<{ locale: Locale }> = ({ locale }) => {
  const m = messagesFor(locale).home;
  return (
    <Layout locale={locale} title={m.title}>
      <section class="hero">
        <h1>{m.heading}</h1>
        <p>{m.body}</p>
        <a class="button" href="/login">{m.cta}</a>
      </section>
    </Layout>
  );
};

export const LoginPage: FC<{ locale: Locale; next: string; showPassword: boolean }> = ({ locale, next, showPassword }) => {
  const m = messagesFor(locale).login;
  return (
    <Layout locale={locale} title={m.title} page="login">
      <section class="card narrow">
        <h1>{m.title}</h1>
        <form data-form="magic-link" data-next={next}>
          <label>{m.email} <input type="email" name="email" required autocomplete="email" /></label>
          <button type="submit">{m.sendLink}</button>
          <p class="status" role="status"></p>
        </form>
        {showPassword ? (
          <details>
            <summary>{m.devSummary}</summary>
            <form data-form="password" data-next={next}>
              <label>{m.name} <input name="name" autocomplete="name" /></label>
              <label>{m.email} <input type="email" name="email" required /></label>
              <label>{m.password} <input type="password" name="password" required minlength={8} /></label>
              <div class="row">
                <button type="submit" name="mode" value="sign-in">{m.signIn}</button>
                <button type="submit" name="mode" value="sign-up" class="secondary">{m.signUp}</button>
              </div>
              <p class="status" role="status"></p>
            </form>
          </details>
        ) : null}
      </section>
    </Layout>
  );
};

export const SpacesPage: FC<{ locale: Locale; user: SessionUser; spaces: SpaceSummary[] }> = ({ locale, user, spaces }) => {
  const m = messagesFor(locale).spaces;
  const roles = { owner: "role.owner", admin: "role.admin", member: "role.member", viewer: "role.viewer" } as const;
  const client = clientMessages[locale];
  const types = [...spaceTypes.values()];
  return (
    <Layout locale={locale} title={m.title} user={user} page="spaces">
      <section>
        <h1>{m.heading}</h1>
        {spaces.length ? (
          <ul class="space-list">
            {spaces.map((s) => (
              <li>
                <a href={`/spaces/${s.id}`}><strong>{s.name}</strong></a>
                <span class="muted">
                  {spaceTypes.get(s.type)?.displayName[locale] ?? s.type} · {client[roles[s.role]]}
                  {s.isDefault ? ` · ${m.isDefault}` : ""}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p class="muted">{m.empty}</p>
        )}
      </section>
      <section class="card">
        <h2>{m.create}</h2>
        <form data-form="create-space">
          <label>{m.type}
            <select name="type">{types.map((t) => <option value={t.id}>{t.displayName[locale]}</option>)}</select>
          </label>
          <label>{m.name} <input name="name" required maxlength={80} placeholder={m.namePlaceholder} /></label>
          <label>{m.displayName} <input name="displayName" maxlength={40} placeholder={m.displayNamePlaceholder} /></label>
          <label>{m.timezone} <input name="timezone" required data-default-timezone /></label>
          <label>{m.language}
            <select name="locale">{LOCALES.map((l) => <option value={l} selected={l === locale}>{LANGUAGE_NAMES[l]}</option>)}</select>
          </label>
          <label>{m.babyName} <input name="babyName" maxlength={40} /></label>
          <label>{m.volumeUnit}
            <select name="volumeUnit"><option value="ml">ml</option><option value="oz">oz</option></select>
          </label>
          <button type="submit">{m.submit}</button>
          <p class="status" role="status"></p>
        </form>
      </section>
    </Layout>
  );
};

/** Rendered on the client from /api/spaces/:id so the page always shows live data. */
export const SpacePage: FC<{ locale: Locale; user: SessionUser; spaceId: string }> = ({ locale, user, spaceId }) => {
  const m = messagesFor(locale).space;
  return (
    <Layout locale={locale} title={m.title} user={user} page="space">
      <div id="space" data-space-id={spaceId}><p class="muted">{m.loading}</p></div>
    </Layout>
  );
};

export const InvitePage: FC<{ locale: Locale; user: SessionUser | null; token: string; spaceName: string | null; role: string | null; error: string | null }> = ({
  locale,
  user,
  token,
  spaceName,
  role,
  error,
}) => {
  const m = messagesFor(locale).invite;
  const roleName = role ? (clientMessages[locale] as Record<string, string>)[`role.${role}`] ?? role : null;
  return (
    <Layout locale={locale} title={m.title} user={user} page="invite">
      <section class="card narrow">
        {error ? (
          <><h1>{m.unavailable}</h1><p>{error}</p></>
        ) : (
          <>
            <h1>{m.join(spaceName ?? "")}</h1>
            <p>{m.invitedAs} <strong>{roleName}</strong>.</p>
            {user ? (
              <form data-form="accept-invite" data-token={token}>
                <label>{m.displayName} <input name="displayName" maxlength={40} placeholder={user.name} /></label>
                <button type="submit">{m.accept}</button>
                <p class="status" role="status"></p>
              </form>
            ) : (
              <a class="button" href={`/login?next=${encodeURIComponent(`/invite/${token}`)}`}>{m.signInToAccept}</a>
            )}
          </>
        )}
      </section>
    </Layout>
  );
};

export const SettingsPage: FC<{ locale: Locale; user: SessionUser; mcpUrl: string }> = ({ locale, user, mcpUrl }) => {
  const m = messagesFor(locale).settings;
  return (
    <Layout locale={locale} title={m.title} user={user} page="settings">
      <section class="card">
        <h2>{m.connect}</h2>
        <p>{m.connectBody}</p>
        <code class="copy">{mcpUrl}</code>
      </section>
      <section class="card">
        <h2>{m.connections}</h2>
        <ul id="connections" class="plain"><li class="muted">{messagesFor(locale).space.loading}</li></ul>
      </section>
      <section class="card">
        <h2>{m.push}</h2>
        <p class="muted">{m.pushIphone}</p>
        <button type="button" data-action="enable-push">{m.enablePush}</button>
        <button type="button" class="secondary" data-action="disable-push">{m.disablePush}</button>
        <p class="status" id="push-status" role="status"></p>
      </section>
    </Layout>
  );
};

export const ConsentPage: FC<{
  locale: Locale;
  user: SessionUser;
  clientName: string;
  clientDomain: string | undefined;
  redirectHost: string;
  redirectIsLoopback: boolean;
  handle: string;
  spaces: SpaceSummary[];
  preselect: string | null;
}> = (p) => {
  const m = messagesFor(p.locale).consent;
  return (
    <Layout locale={p.locale} title={m.title} user={p.user}>
      <section class="card narrow">
        <p class="muted">{m.signedInAs(p.user.email)}</p>
        <h1>{m.heading(p.clientName)}</h1>
        {p.clientDomain ? <p>{m.publishedBy} <code>{p.clientDomain}</code></p> : <p class="warn">{m.unverified}</p>}
        <p>{m.returnedTo} <code>{p.redirectHost}</code>{p.redirectIsLoopback ? m.loopback : ""}.</p>
        <p>{m.actsAsYou}</p>
        <form method="post">
          <input type="hidden" name="handle" value={p.handle} />
          <fieldset>
            <legend>{m.access}</legend>
            <label class="choice">
              <input type="radio" name="access" value="root" checked={!p.preselect} />
              {m.allSpaces}
            </label>
            {p.spaces.map((s) => (
              <label class="choice">
                <input type="radio" name="access" value={s.id} checked={p.preselect === s.id} />
                {m.onlySpace(s.name)}
              </label>
            ))}
          </fieldset>
          <div class="row">
            <button type="submit" name="decision" value="deny" class="secondary">{m.deny}</button>
            <button type="submit" name="decision" value="approve">{m.allow}</button>
          </div>
        </form>
      </section>
    </Layout>
  );
};

export const ReleasesPage: FC<{ locale: Locale; user: SessionUser | null }> = ({ locale, user }) => {
  const m = messagesFor(locale).releases;
  const running = appVersion();
  return (
    <Layout locale={locale} title={m.title} user={user} page="releases">
      <section>
        <h1>{m.title}</h1>
        <p class="muted">{m.running(running)}</p>
        {RELEASES.map((r) => (
          <article class="card release" id={r.version}>
            <h2>
              {r.version} <span class="muted">· {r.date}</span>
              {r.version === running ? <span class="pill">{m.current}</span> : null}
            </h2>
            <ul>{r.notes[locale].map((note) => <li>{note}</li>)}</ul>
          </article>
        ))}
      </section>
    </Layout>
  );
};

export const ErrorPage: FC<{ locale: Locale; user?: SessionUser | null; title: string; message: string }> = ({ locale, user, title, message }) => (
  <Layout locale={locale} title={title} user={user ?? null}>
    <section class="card narrow"><h1>{title}</h1><p>{message}</p></section>
  </Layout>
);
