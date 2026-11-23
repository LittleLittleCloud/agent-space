import type { Child, FC } from "hono/jsx";

import type { SessionUser } from "./auth";
import type { SpaceSummary } from "./platform/spaces";

const Layout: FC<{ title: string; user?: SessionUser | null; page?: string; children?: Child }> = ({ title, user, page, children }) => (
  <html lang="zh-CN">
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
        {user ? (
          <nav>
            <a href="/spaces">Spaces</a>
            <a href="/settings">Settings</a>
            <button type="button" class="link" data-action="sign-out">Sign out</button>
          </nav>
        ) : (
          <nav><a href="/login">Sign in</a></nav>
        )}
      </header>
      <main>{children}</main>
      <script type="module" src="/app.js"></script>
    </body>
  </html>
);

export const HomePage: FC = () => (
  <Layout title="Home">
    <section class="hero">
      <h1>Shared spaces your agents can use</h1>
      <p>Create a space, invite your family, connect it to Claude, ChatGPT or any MCP agent. Everyone logs through their own agent; everyone sees the same records.</p>
      <a class="button" href="/login">Get started</a>
    </section>
  </Layout>
);

export const LoginPage: FC<{ next: string; showPassword: boolean }> = ({ next, showPassword }) => (
  <Layout title="Sign in" page="login">
    <section class="card narrow">
      <h1>Sign in</h1>
      <form data-form="magic-link" data-next={next}>
        <label>Email <input type="email" name="email" required autocomplete="email" /></label>
        <button type="submit">Email me a sign-in link</button>
        <p class="status" role="status"></p>
      </form>
      {showPassword ? (
        <details>
          <summary>Development: email and password</summary>
          <form data-form="password" data-next={next}>
            <label>Name <input name="name" autocomplete="name" /></label>
            <label>Email <input type="email" name="email" required /></label>
            <label>Password <input type="password" name="password" required minlength={8} /></label>
            <div class="row">
              <button type="submit" name="mode" value="sign-in">Sign in</button>
              <button type="submit" name="mode" value="sign-up" class="secondary">Create account</button>
            </div>
            <p class="status" role="status"></p>
          </form>
        </details>
      ) : null}
    </section>
  </Layout>
);

export const SpacesPage: FC<{ user: SessionUser; spaces: SpaceSummary[]; types: { id: string; displayName: string }[] }> = ({ user, spaces, types }) => (
  <Layout title="Spaces" user={user} page="spaces">
    <section>
      <h1>Your spaces</h1>
      {spaces.length ? (
        <ul class="space-list">
          {spaces.map((s) => (
            <li>
              <a href={`/spaces/${s.id}`}><strong>{s.name}</strong></a>
              <span class="muted">{types.find((t) => t.id === s.type)?.displayName ?? s.type} · {s.role}{s.isDefault ? " · default" : ""}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p class="muted">No spaces yet. Create one, or open an invitation link someone sent you.</p>
      )}
    </section>
    <section class="card">
      <h2>Create a space</h2>
      <form data-form="create-space">
        <label>Type
          <select name="type">{types.map((t) => <option value={t.id}>{t.displayName}</option>)}</select>
        </label>
        <label>Name <input name="name" required maxlength={80} placeholder="小满的喂养记录" /></label>
        <label>Your name in this space <input name="displayName" maxlength={40} placeholder="妈妈" /></label>
        <label>Time zone <input name="timezone" required data-default-timezone /></label>
        <label>Baby's name (optional) <input name="babyName" maxlength={40} /></label>
        <label>Volume unit
          <select name="volumeUnit"><option value="ml">ml</option><option value="oz">oz</option></select>
        </label>
        <button type="submit">Create</button>
        <p class="status" role="status"></p>
      </form>
    </section>
  </Layout>
);

/** Rendered on the client from /api/spaces/:id so the page always shows live data. */
export const SpacePage: FC<{ user: SessionUser; spaceId: string }> = ({ user, spaceId }) => (
  <Layout title="Space" user={user} page="space">
    <div id="space" data-space-id={spaceId}><p class="muted">Loading…</p></div>
  </Layout>
);

export const InvitePage: FC<{ user: SessionUser | null; token: string; spaceName: string | null; role: string | null; error: string | null }> = ({ user, token, spaceName, role, error }) => (
  <Layout title="Invitation" user={user} page="invite">
    <section class="card narrow">
      {error ? (
        <><h1>Invitation unavailable</h1><p>{error}</p></>
      ) : (
        <>
          <h1>Join “{spaceName}”</h1>
          <p>You were invited as <strong>{role}</strong>.</p>
          {user ? (
            <form data-form="accept-invite" data-token={token}>
              <label>Your name in this space <input name="displayName" maxlength={40} placeholder={user.name} /></label>
              <button type="submit">Accept invitation</button>
              <p class="status" role="status"></p>
            </form>
          ) : (
            <a class="button" href={`/login?next=${encodeURIComponent(`/invite/${token}`)}`}>Sign in to accept</a>
          )}
        </>
      )}
    </section>
  </Layout>
);

export const SettingsPage: FC<{ user: SessionUser; mcpUrl: string }> = ({ user, mcpUrl }) => (
  <Layout title="Settings" user={user} page="settings">
    <section class="card">
      <h2>Connect an agent</h2>
      <p>Add this MCP URL to your agent to reach every space you belong to. Each space page also shows a URL limited to that space.</p>
      <code class="copy">{mcpUrl}</code>
    </section>
    <section class="card">
      <h2>Connected agents</h2>
      <ul id="connections" class="plain"><li class="muted">Loading…</li></ul>
    </section>
    <section class="card">
      <h2>Notifications on this device</h2>
      <p class="muted">On iPhone, first add Agent Space to your home screen (Share → Add to Home Screen), then open it from there.</p>
      <button type="button" data-action="enable-push">Enable notifications</button>
      <button type="button" class="secondary" data-action="disable-push">Disable</button>
      <p class="status" id="push-status" role="status"></p>
    </section>
  </Layout>
);

export const ConsentPage: FC<{
  user: SessionUser;
  clientName: string;
  clientDomain: string | undefined;
  redirectHost: string;
  redirectIsLoopback: boolean;
  handle: string;
  spaces: SpaceSummary[];
  preselect: string | null;
}> = (p) => (
  <Layout title="Authorize" user={p.user}>
    <section class="card narrow">
      <p class="muted">Signed in as {p.user.email}</p>
      <h1>Allow {p.clientName} to use your spaces?</h1>
      {p.clientDomain ? <p>Published by <code>{p.clientDomain}</code></p> : <p class="warn">This client registered itself; its name is not verified.</p>}
      <p>Access will be returned to <code>{p.redirectHost}</code>{p.redirectIsLoopback ? " — an app on this computer" : ""}.</p>
      <p>The agent acts as you: it can do exactly what your role allows in each space. Inviting or removing people stays in this web app.</p>
      <form method="post">
        <input type="hidden" name="handle" value={p.handle} />
        <fieldset>
          <legend>Access</legend>
          <label class="choice">
            <input type="radio" name="access" value="root" checked={!p.preselect} />
            All my spaces, including ones I join later
          </label>
          {p.spaces.map((s) => (
            <label class="choice">
              <input type="radio" name="access" value={s.id} checked={p.preselect === s.id} />
              Only “{s.name}”
            </label>
          ))}
        </fieldset>
        <div class="row">
          <button type="submit" name="decision" value="deny" class="secondary">Deny</button>
          <button type="submit" name="decision" value="approve">Allow</button>
        </div>
      </form>
    </section>
  </Layout>
);

export const ErrorPage: FC<{ user?: SessionUser | null; title: string; message: string }> = ({ user, title, message }) => (
  <Layout title={title} user={user ?? null}>
    <section class="card narrow"><h1>{title}</h1><p>{message}</p></section>
  </Layout>
);
