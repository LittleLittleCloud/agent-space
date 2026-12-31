import type { Child, FC } from "hono/jsx";
import { raw } from "hono/html";

import type { SessionUser } from "./auth";
import { LOCALES, type Locale } from "./i18n";
import { clientMessages, messagesFor } from "./i18n/messages";
import { type Bill, type BillItem, type BillLine, type SpaceBill } from "./platform/billing";
import type { Payments } from "./platform/billing-service";
import type { PlanView } from "./platform/plans";
import { USAGE_DAYS, type Usage } from "./platform/usage";
import type { SpaceSummary } from "./platform/spaces";
import { PRIVACY } from "./privacy";
import { TERMS } from "./terms";
import { RELEASES } from "./releases";
import { SeoTags, localizedPath } from "./seo";
import { spaceTypes } from "./spaces/registry";
import { SITE, type SiteInfo, brandOf, projectSite, site } from "./sites";
import { Faq } from "./sites/faq";
import { FeedHome } from "./sites/feed/home";
import { MachineHome } from "./sites/machine/home";
import { MachineLayout } from "./sites/machine/layout";
import { machineSiteMessages } from "./sites/machine/messages";
import { appVersion } from "./version";

const LANGUAGE_NAMES: Record<Locale, string> = { "zh-CN": "中文", en: "English" };
/** Every zone the server accepts, by its canonical name. */
const TIME_ZONES = [...new Set(["UTC", ...Intl.supportedValuesOf("timeZone")])];

/** Browser strings for this locale: platform ones plus each space type's, under `types.<id>.`. */
function clientStrings(locale: Locale): Record<string, string> {
  const strings: Record<string, string> = { ...clientMessages[locale] };
  for (const key in strings) strings[key] = strings[key]!.replace("{brand}", brandOf(locale));
  for (const type of spaceTypes.values()) {
    for (const [key, value] of Object.entries(type.uiMessages?.[locale] ?? {})) strings[`types.${type.id}.${key}`] = value;
    strings[`types.${type.id}.displayName`] = type.displayName[locale];
  }
  return strings;
}

/** JSON inside <script type="application/json"> must not be able to close the tag. */
export const safeJson = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");

/** Stroke icons (24×24, currentColor). public/icons.js has the browser's copy. */
const ICON_PATHS: Record<string, string> = {
  home: '<path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z"/>',
  trends: '<path d="M3 17l5-5 4 3 8-8M15 7h5v5"/>',
  growth: '<path d="M12 21v-9M12 12c0-4-3-7-8-7 0 5 3 7 8 7zM12 12c0-3 2.5-6 7-6 0 4.5-2.5 6-7 6z"/>',
  album: '<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><circle cx="9" cy="10" r="1.6"/><path d="M20.5 15.5l-5-5L6 19"/>',
  activity: '<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
  family: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14.5a6.5 6.5 0 0 1 3.5 5.5"/>',
  spaces: '<rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/>',
  usage: '<path d="M4 20h16M6.5 16v-5M12 16V5M17.5 16V9"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  chevronDown: '<path d="M6 9l6 6 6-6"/>',
  updown: '<path d="M8 9l4-4 4 4M8 15l4 4 4-4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  chevronRight: '<path d="M9 6l6 6-6 6"/>',
  feeding: '<path d="M9 3h6M10 3v3L8 9v10a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2V9l-2-3V3M8 13h8"/>',
  machine: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  actions: '<path d="M13 3L5 14h6l-1 7 8-11h-6z"/>',
  app: '<path d="M8 8l-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14"/>',
  signOut: '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l5-5-5-5M15 12H3"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  agent: '<rect x="5" y="8" width="14" height="11" rx="3"/><path d="M12 4v4M9 13h.01M15 13h.01M2 13v2M22 13v2"/>',
  chat: '<path d="M4 5h16v11H8l-4 4z"/>',
  rocket: '<path d="M5 15l4 4M14 4c3 0 6 3 6 6l-7 7-6-6z"/><circle cx="14.5" cy="9.5" r="1.5"/>',
  share: '<circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.2 11l7.6-4M8.2 13l7.6 4"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
};
/** Icon and colour class of each space type's badge. */
const TYPE_BADGE: Record<string, { icon: string; cls: string }> = { feeding: { icon: "feeding", cls: "k-feed" }, machine: { icon: "machine", cls: "k-sleep" }, app: { icon: "app", cls: "k-diaper" } };
const badge = (type: string) => TYPE_BADGE[type] ?? { icon: "spaces", cls: "" };

export const Icon: FC<{ name: string; size?: number }> = ({ name, size = 20 }) =>
  raw(
    `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name] ?? ""}</svg>`,
  );

/** A space's badge: its own icon if it has one, else its type's. Decorative: the name is always next to it. */
const SpaceBadge: FC<{ type: string; icon?: string | null | undefined; large?: boolean; size?: number; style?: string }> = ({ type, icon, large, size, style }) => (
  <span class={`dot ${large ? "lg " : ""}${icon ? "own" : badge(type).cls}`} style={style}>
    {icon ? <img src={icon} alt="" /> : <Icon name={badge(type).icon} {...(size ? { size } : {})} />}
  </span>
);

const initial = (text: string) => [...(text.trim() || "?")][0]!.toUpperCase();

/** Where the signed-in shell is: inside one space (its pages) or on account-level pages. */
export type ShellNav = {
  spaces: SpaceSummary[];
  /** The space being viewed, when the page belongs to one. */
  space?: { id: string; name: string; type: string } | null;
  /** Current page: a space view ("home", "activity", "settings", a type view) or "spaces" / "usage" / "account". */
  current: string;
};

export type NavItem = { id: string; href: string; label: string; icon: string };

export function navItems(locale: Locale, nav: ShellNav): NavItem[] {
  const m = messagesFor(locale).nav;
  if (!nav.space) {
    return [
      { id: "spaces", href: "/spaces", label: m.mySpaces, icon: "spaces" },
      { id: "agents", href: "/agents", label: m.agents, icon: "agent" },
      { id: "usage", href: "/usage", label: m.usage, icon: "usage" },
      { id: "account", href: "/settings", label: m.account, icon: "settings" },
    ];
  }
  const base = `/spaces/${nav.space.id}`;
  const type = spaceTypes.get(nav.space.type);
  const typeViews = (type?.webViews ?? []).map((view) => ({
    id: view,
    href: `${base}/${view}`,
    label: type?.uiMessages?.[locale]?.[`view.${view}`] ?? view,
    icon: view in ICON_PATHS ? view : "activity",
  }));
  return [
    { id: "home", href: base, label: m.home, icon: "home" },
    ...typeViews,
    { id: "activity", href: `${base}/activity`, label: m.activity, icon: "activity" },
    { id: "settings", href: `${base}/settings`, label: m.members, icon: "family" },
  ];
}

export const LangLinks: FC<{ locale: Locale }> = ({ locale }) => (
  <span class="lang-switch">
    {LOCALES.map((l) =>
      l === locale ? <strong>{LANGUAGE_NAMES[l]}</strong> : <a href={`/locale/${l}`} hreflang={l} lang={l}>{LANGUAGE_NAMES[l]}</a>,
    )}
  </span>
);

export const AccountMenu: FC<{ locale: Locale; user: SessionUser; align?: "right" | "up" }> = ({ locale, user, align }) => {
  const m = messagesFor(locale).nav;
  return (
    <details class="menu">
      <summary aria-label={m.accountMenu} class="avatar sm">{initial(user.name || user.email)}</summary>
      <div class={`menu-pop ${align === "right" ? "right" : ""}`} style={align === "up" ? "top:auto;bottom:calc(100% + 6px)" : ""}>
        <div class="menu-label">{user.email}</div>
        <a href="/spaces"><Icon name="spaces" size={18} />{m.mySpaces}</a>
        <a href="/agents"><Icon name="agent" size={18} />{m.agents}</a>
        <a href="/usage"><Icon name="usage" size={18} />{m.usage}</a>
        <a href="/settings"><Icon name="settings" size={18} />{m.account}</a>
        <hr />
        <div class="menu-label">{m.language}</div>
        {LOCALES.map((l) => (
          <a href={`/locale/${l}`} hreflang={l} lang={l} aria-current={l === locale ? "page" : undefined}>
            <Icon name="globe" size={18} />{LANGUAGE_NAMES[l]}
          </a>
        ))}
        <hr />
        <button type="button" data-action="sign-out"><Icon name="signOut" size={18} />{m.signOut}</button>
      </div>
    </details>
  );
};

export const SpaceSwitcherMenu: FC<{ locale: Locale; nav: ShellNav }> = ({ locale, nav }) => {
  const m = messagesFor(locale).nav;
  return (
    <div class="menu-pop">
      {nav.spaces.map((s) => (
        <a href={`/spaces/${s.id}`} aria-current={s.id === nav.space?.id ? "page" : undefined}>
          <SpaceBadge type={s.type} icon={s.icon} style="width:28px;height:28px" size={16} />
          {s.name}
        </a>
      ))}
      <hr />
      <a href="/spaces"><Icon name="spaces" size={18} />{m.allSpaces}</a>
      <a href="/spaces/new"><Icon name="plus" size={18} />{m.newSpace}</a>
    </div>
  );
};

const Brand: FC<{ locale: Locale; href: string; of?: SiteInfo }> = ({ locale, href, of = site }) => (
  <a class="brand" href={href}><span class="brand-mark">{of.mark}</span>{brandOf(locale, of)}</a>
);

export type LayoutProps = { locale: Locale; title: string; description?: string; /** Set on public pages: the page's path without its language (src/seo.tsx). */ path?: string; /** The project's page instead of this product's (signed out only). */ of?: SiteInfo; user?: SessionUser | null; page?: string; nav?: ShellNav; narrow?: boolean; data?: Record<string, string>; children?: Child };

export const Head: FC<{ locale: Locale; title: string; description?: string | undefined; path?: string | undefined; of?: SiteInfo | undefined }> = ({ locale, title, description, path, of = site }) => (
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <title>{`${title} · ${brandOf(locale, of)}`}</title>
    <SeoTags locale={locale} title={`${title} · ${brandOf(locale, of)}`} description={description} path={path} of={of} />
    {of.manifest ? <link rel="manifest" href={of.manifest} /> : null}
    <meta name="theme-color" content={of.themeColor?.light ?? "#f6f4ef"} media="(prefers-color-scheme: light)" />
    <meta name="theme-color" content={of.themeColor?.dark ?? "#0e1311"} media="(prefers-color-scheme: dark)" />
    <link rel="icon" href="/favicon.ico" sizes="48x48" />
    <link rel="icon" href={of.icon} type="image/svg+xml" />
    <link rel="stylesheet" href="/styles.css" />
    {of.stylesheet ? <link rel="stylesheet" href={of.stylesheet} /> : null}
  </head>
);

export const Scripts: FC<{ locale: Locale }> = ({ locale }) => (
  <>
    <div class="toast-host" id="toasts" aria-live="polite"></div>
    <script type="application/json" id="i18n">{raw(safeJson({ locale, strings: clientStrings(locale) }))}</script>
    <script type="module" src="/app.js"></script>
  </>
);

/** Version and release notes, on every page. */
export const Footer: FC<{ locale: Locale; of?: SiteInfo }> = ({ locale, of = site }) => (
  <footer class="site-footer">
    <span>{brandOf(locale, of)} <span class="version" data-version={appVersion()}>{appVersion()}</span></span>
    {SITE === "machine" ? <a href={localizedPath("/pricing", locale)}>{machineSiteMessages[locale].pricing}</a> : null}
    <a href={localizedPath("/releases", locale)}>{messagesFor(locale).footer.releaseNotes}</a>
    <a href={localizedPath("/privacy", locale)}>{messagesFor(locale).footer.privacy}</a>
    <a href={localizedPath("/terms", locale)}>{messagesFor(locale).footer.terms}</a>
  </footer>
);

export const Layout: FC<LayoutProps> = (props) => {
  if (SITE === "machine") return <MachineLayout {...props} />;
  const { locale, title, description, path, of = site, user, page, nav, narrow, data, children } = props;
  const m = messagesFor(locale);
  const dataAttrs = Object.fromEntries(Object.entries(data ?? {}).map(([k, v]) => [`data-${k}`, v]));
  if (!user) {
    return (
      <html lang={locale}>
        <Head locale={locale} title={title} description={description} path={path} of={of} />
        <body data-page={page ?? ""} class="plain" {...dataAttrs}>
          <header class="plain-top">
            <Brand locale={locale} href={localizedPath("/", locale)} of={of} />
            <span class="row" style="gap:16px">
              <LangLinks locale={locale} />
              {of !== projectSite && page !== "login" ? (
                <a class="btn sm secondary" href="/login">{m.nav.signIn}</a>
              ) : null}
            </span>
          </header>
          <main class={`content ${narrow ? "narrow" : ""}`}>{children}</main>
          <Footer locale={locale} of={of} />
          <Scripts locale={locale} />
        </body>
      </html>
    );
  }
  const shell: ShellNav = nav ?? { spaces: [], current: "" };
  const items = navItems(locale, shell);
  const inSpace = Boolean(shell.space);
  // Pages outside the navigation (an invitation, OAuth consent) have no tabs on phones.
  const hasTabs = inSpace || items.some((item) => item.id === shell.current);
  return (
    <html lang={locale}>
      <Head locale={locale} title={title} description={description} path={path} />
      <body data-page={page ?? ""} class={hasTabs ? "has-tabbar" : ""} {...dataAttrs}>
        <div class="shell">
          <aside class="sidebar">
            <Brand locale={locale} href="/spaces" />
            {inSpace ? (
              <details class="menu">
                <summary class="switcher-card">
                  <SpaceBadge type={shell.space!.type} icon={shell.spaces.find((s) => s.id === shell.space!.id)?.icon} large style="width:36px;height:36px;border-radius:11px" />
                  <span class="grow"><strong style="font-size:14px">{shell.space!.name}</strong><span class="small muted">{m.nav.switchSpace}</span></span>
                  <Icon name="updown" size={16} />
                </summary>
                <SpaceSwitcherMenu locale={locale} nav={shell} />
              </details>
            ) : null}
            <nav class="side-nav" aria-label={m.nav.mainNav}>
              {items.map((item) => (
                <a href={item.href} aria-current={item.id === shell.current ? "page" : undefined}><Icon name={item.icon} />{item.label}</a>
              ))}
            </nav>
            <div class="side-spacer"></div>
            <div class="side-account">
              <AccountMenu locale={locale} user={user} align="up" />
              <span class="grow" style="display:flex;flex-direction:column">
                <strong style="font-size:14px">{user.name || user.email}</strong>
                <LangLinks locale={locale} />
              </span>
            </div>
          </aside>
          <div class="main-col">
            <header class="topbar">
              {inSpace ? (
                <details class="menu">
                  <summary class="switcher">
                    <span class="switcher-name">{shell.space!.name}<Icon name="chevronDown" size={18} /></span>
                    <span class="switcher-sub" id="space-sub">{m.nav.switchSpace}</span>
                  </summary>
                  <SpaceSwitcherMenu locale={locale} nav={shell} />
                </details>
              ) : (
                <Brand locale={locale} href="/spaces" />
              )}
              <AccountMenu locale={locale} user={user} align="right" />
            </header>
            <main class={`content ${narrow ? "narrow" : ""}`}>{children}</main>
            <Footer locale={locale} />
          </div>
          {hasTabs ? (
            <nav class="tabbar" aria-label={m.nav.mainNav} style={`--tabs:${items.length}`}>
              {items.map((item) => (
                <a href={item.href} aria-current={item.id === shell.current ? "page" : undefined}><Icon name={item.icon} size={24} />{item.label}</a>
              ))}
            </nav>
          ) : null}
        </div>
        <Scripts locale={locale} />
      </body>
    </html>
  );
};

export const HomePage: FC<{ locale: Locale }> = ({ locale }) => {
  if (SITE === "machine") return <MachineHome locale={locale} />;
  if (SITE === "feed") return <FeedHome locale={locale} />;
  const m = messagesFor(locale).home;
  const stepIcons = [["chat", "k-sleep"], ["rocket", "k-feed"], ["share", "k-diaper"]] as const;
  const totalVotes = m.vote.options.reduce((sum, [, n]) => sum + n, 0) || 1;
  return (
    <Layout locale={locale} title={m.title} description={m.description} path="/">
      <section class="hero">
        <h1>{m.heading}</h1>
        <div><a class="btn lg" href="/login">{m.cta}</a></div>
      </section>
      <div class="steps">
        {m.steps.map((step, i) => (
          <div class="step">
            <span class={`dot ${stepIcons[i]![1]}`}><Icon name={stepIcons[i]![0]} /></span>
            {step.title}
            <small class="muted">{step.body}</small>
          </div>
        ))}
      </div>
      <div class="examples" aria-hidden="true">
        <div class="ex">
          <strong>{m.vote.title}</strong>
          {m.vote.options.map(([label, n]) => (
            <>
              <div class="small">{label} <span class="muted">· {n}</span></div>
              <div class="bar"><i style={`width:${Math.round((n / totalVotes) * 100)}%`}></i></div>
            </>
          ))}
        </div>
        <div class="ex">
          <strong>{m.todo.title}</strong>
          {m.todo.items.map(([label, done]) => <div class={`chk${done ? " done" : ""}`}><span></span>{label}</div>)}
        </div>
        <div class="ex">
          <strong>{m.ledger.title}</strong>
          {m.ledger.rows.map(([label, amount]) => <div class="spread small"><span>{label}</span><span class="num">{amount}</span></div>)}
          <div class="spread small muted"><span>{m.ledger.total[0]}</span><span class="num">{m.ledger.total[1]}</span></div>
        </div>
      </div>
      <p class="small muted" style="margin-top:24px"><a href="/agents">{m.connect}</a></p>
      <Faq title={m.faqTitle} items={m.faq} />
      <section class="other-sites">
        <p class="small muted">{m.sitesTitle}</p>
        <div class="other-sites-list">
          {(["feed", "machine"] as const).map((key) => (
            <a class="other-site" href={`https://${key}.littlelittlecloud.com`}>
              <img src={`/${key}/icon.svg`} alt="" width={28} height={28} />
              <span><strong>{m.sites[key][0]}</strong><small class="muted">{m.sites[key][1]}</small></span>
            </a>
          ))}
        </div>
      </section>
    </Layout>
  );
};

export const LoginPage: FC<{ locale: Locale; next: string; showPassword: boolean }> = ({ locale, next, showPassword }) => {
  const m = messagesFor(locale).login;
  return (
    <Layout locale={locale} title={m.title} page="login" narrow>
      <section class="card stack">
        <h1>{m.title}</h1>
        <p class="muted small">{m.intro}</p>
        <form data-form="send-code" data-next={next} class="stack">
          <label class="field">{m.email}<input type="email" name="email" required autocomplete="email" /></label>
          <button type="submit" class="btn block">{m.sendCode}</button>
          <p class="status" role="status"></p>
        </form>
        <form data-form="enter-code" data-next={next} class="stack" hidden>
          <p class="status" role="status"></p>
          <label class="field">
            {m.code}
            <input class="code-input" name="code" required inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength={6} />
          </label>
          <button type="submit" class="btn block">{m.signInWithCode}</button>
          <div class="form-actions">
            <button type="button" class="link-btn" data-action="resend-code">{m.resend}</button>
            <button type="button" class="link-btn" data-action="change-email">{m.changeEmail}</button>
          </div>
        </form>
        {showPassword ? (
          <details>
            <summary class="small muted" style="cursor:pointer">{m.devSummary}</summary>
            <form data-form="password" data-next={next} class="stack" style="margin-top:12px">
              <label class="field">{m.name}<input name="name" autocomplete="name" /></label>
              <label class="field">{m.email}<input type="email" name="email" required /></label>
              <label class="field">{m.password}<input type="password" name="password" required minlength={8} /></label>
              <div class="form-actions">
                <button type="submit" name="mode" value="sign-in" class="btn">{m.signIn}</button>
                <button type="submit" name="mode" value="sign-up" class="btn secondary">{m.signUp}</button>
              </div>
              <p class="status" role="status"></p>
            </form>
          </details>
        ) : null}
      </section>
    </Layout>
  );
};

/** Where the email's link lands. It never signs in on load; see the route in index.tsx. */
export const LoginCodePage: FC<{ locale: Locale; email: string; code: string; next: string }> = ({ locale, email, code, next }) => {
  const m = messagesFor(locale).login;
  const complete = /^\S+@\S+$/.test(email) && /^\d{6}$/.test(code);
  return (
    <Layout locale={locale} title={m.codeTitle(brandOf(locale))} page="login" narrow>
      <section class="card stack">
        <h1>{m.codeTitle(brandOf(locale))}</h1>
        {complete ? (
          <form data-form="confirm-code" data-next={next} data-email={email} data-code={code} class="stack">
            <p>{m.codeAs(email)}</p>
            <button type="submit" class="btn block">{m.codeContinue}</button>
            <p class="status" role="status"></p>
            <p class="muted small">{m.codeOtherApp}</p>
          </form>
        ) : (
          <>
            <p class="error-text">{m.codeBroken}</p>
            <a class="btn block" href={`/login?next=${encodeURIComponent(next)}`}>{m.backToLogin}</a>
          </>
        )}
      </section>
    </Layout>
  );
};

export const SpacesPage: FC<{ locale: Locale; user: SessionUser; spaces: SpaceSummary[] }> = ({ locale, user, spaces }) => {
  const m = messagesFor(locale).spaces;
  const client = clientMessages[locale] as Record<string, string>;
  return (
    <Layout locale={locale} title={m.title} user={user} page="spaces" nav={{ spaces, current: "spaces" }}>
      <div class="stack">
        <div class="page-head">
          <h1>{m.heading}</h1>
        </div>
        {spaces.length ? null : <p class="card muted">{m.empty}</p>}
        <div class="space-cards">
          {spaces.map((s) => (
            <a class="space-card" href={`/spaces/${s.id}`} data-space-card={s.id} data-type={s.type} data-timezone={s.timezone}>
              <div class="row" style="gap:12px;flex-wrap:nowrap">
                <SpaceBadge type={s.type} icon={s.icon} large size={22} />
                <span class="grow" style="display:flex;flex-direction:column">
                  <span class="name">{s.name}</span>
                  <span class="small muted">
                    {spaceTypes.get(s.type)?.displayName[locale] ?? s.type} · {client[`role.${s.role}`]}
                    {s.isDefault ? ` · ${m.isDefault}` : ""}
                  </span>
                </span>
                <span class="muted"><Icon name="chevronRight" /></span>
              </div>
              <div class="facts" data-facts></div>
            </a>
          ))}
          <a class="new-space" href="/spaces/new" aria-label={m.create}><Icon name="plus" />{m.createTile}</a>
        </div>
      </div>
    </Layout>
  );
};

export const NewSpacePage: FC<{ locale: Locale; user: SessionUser; spaces: SpaceSummary[] }> = ({ locale, user, spaces }) => {
  const m = messagesFor(locale).spaces;
  // App first: it is what most people come for. The registry order stays as it is for the API.
  const types = [...spaceTypes.values()].sort((a, b) => Number(b.id === "app") - Number(a.id === "app"));
  return (
    <Layout locale={locale} title={m.newTitle} user={user} page="new-space" nav={{ spaces, current: "spaces" }}>
      <div class="stack" style="max-width:640px">
        <div class="page-head">
          <h1>{m.newTitle}</h1>
        </div>
        <form data-form="create-space" class="card stack">
          <fieldset>
            <legend class="sr-only">{m.type}</legend>
            <div class="type-grid">
              {types.map((t, i) => (
                <label class="radio-card">
                  <input type="radio" name="type" value={t.id} checked={i === 0} />
                  <span class={`dot ${badge(t.id).cls}`}><Icon name={badge(t.id).icon} size={18} /></span>
                  <strong>{t.displayName[locale]}</strong>
                  <span class="small muted">{m.typeBlurbs[t.id] ?? t.description[locale]}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div class="form-grid two">
            <label class="field">{m.name}<input name="name" required maxlength={80} placeholder={m.namePlaceholder} /></label>
            <label class="field">{m.displayName}<input name="displayName" maxlength={40} placeholder={m.displayNamePlaceholder} /></label>
            <label class="field" data-type-field="feeding">{m.babyName}<input name="babyName" maxlength={40} /></label>
            <label class="field" data-type-field="feeding">{m.volumeUnit}
              <select name="volumeUnit"><option value="ml">ml</option><option value="oz">oz</option></select>
            </label>
          </div>
          <details class="more-fields">
            <summary class="small muted">{m.more} · <span data-summary="timezone">UTC</span> · <span data-summary="locale">{LANGUAGE_NAMES[locale]}</span></summary>
            <div class="form-grid two" style="margin-top:12px">
              <label class="field">{m.timezone}
                <select name="timezone" required data-default-timezone>
                  {TIME_ZONES.map((tz) => <option value={tz} selected={tz === "UTC"}>{tz.replaceAll("_", " ")}</option>)}
                </select>
              </label>
              <label class="field">{m.language}
                <select name="locale">{LOCALES.map((l) => <option value={l} selected={l === locale}>{LANGUAGE_NAMES[l]}</option>)}</select>
              </label>
            </div>
          </details>
          <div class="form-actions">
            <button type="submit" class="btn">{m.submit}</button>
            <a class="btn ghost" href="/spaces">{m.cancel}</a>
          </div>
          <p class="status" role="status"></p>
        </form>
      </div>
    </Layout>
  );
};

/** Rendered on the client from /api/spaces/:id (public/space.js) so the page always shows live data. */
export const SpacePage: FC<{ locale: Locale; user: SessionUser; spaceId: string; view: string; spaces: SpaceSummary[] }> = ({ locale, user, spaceId, view, spaces }) => {
  const m = messagesFor(locale).space;
  const space = spaces.find((s) => s.id === spaceId) ?? null;
  return (
    <Layout
      locale={locale}
      title={space?.name ?? m.title}
      user={user}
      page="space"
      nav={{ spaces, space, current: view }}
      data={{ "space-id": spaceId, view, type: space?.type ?? "" }}
    >
      <div id="space" aria-busy="true">
        <span class="sr-only">{m.loading}</span>
        <div class="stack">
          <div class="skeleton" style="height:200px"></div>
          <div class="skeleton" style="height:120px"></div>
          <div class="skeleton" style="height:260px"></div>
        </div>
      </div>
    </Layout>
  );
};

export const InvitePage: FC<{ locale: Locale; user: SessionUser | null; token: string; spaceName: string | null; role: string | null; error: string | null; spaces?: SpaceSummary[] }> = ({
  locale,
  user,
  token,
  spaceName,
  role,
  error,
  spaces,
}) => {
  const m = messagesFor(locale).invite;
  const roleName = role ? (clientMessages[locale] as Record<string, string>)[`role.${role}`] ?? role : null;
  return (
    <Layout locale={locale} title={m.title} user={user} page="invite" nav={{ spaces: spaces ?? [], current: "" }} narrow>
      <section class="card stack">
        {error ? (
          <><h1>{m.unavailable}</h1><p>{error}</p></>
        ) : (
          <>
            <h1>{m.join(spaceName ?? "")}</h1>
            <p>{m.invitedAs} <strong>{roleName}</strong>.</p>
            {user ? (
              <form data-form="accept-invite" data-token={token} class="stack">
                <label class="field">{m.displayName}<input name="displayName" maxlength={40} placeholder={user.name} /></label>
                <button type="submit" class="btn block">{m.accept}</button>
                <p class="status" role="status"></p>
              </form>
            ) : (
              <a class="btn block" href={`/login?next=${encodeURIComponent(`/invite/${token}`)}`}>{m.signInToAccept}</a>
            )}
          </>
        )}
      </section>
    </Layout>
  );
};

export const SettingsPage: FC<{ locale: Locale; user: SessionUser; spaces: SpaceSummary[] }> = ({ locale, user, spaces }) => {
  const m = messagesFor(locale).settings;
  return (
    <Layout locale={locale} title={m.title} user={user} page="settings" nav={{ spaces, current: "account" }}>
      <div class="stack" style="max-width:720px">
        <div class="page-head"><div><h1>{messagesFor(locale).nav.account}</h1><p class="sub">{user.email}</p></div></div>
        <h2 class="group-title">{m.push}</h2>
        <section class="card stack-sm">
          <p class="small muted">{m.pushIphone(brandOf(locale))}</p>
          <div class="form-actions">
            <button type="button" class="btn" data-action="enable-push">{m.enablePush}</button>
            <button type="button" class="btn secondary" data-action="disable-push">{m.disablePush}</button>
          </div>
          <p class="status" id="push-status" role="status"></p>
        </section>
        <p class="small"><a href="/agents">{m.agentsLink}</a></p>
      </div>
    </Layout>
  );
};

/** How to connect an agent (all spaces or one) and the agents already connected. */
/** App Space's listing in Claude's plugin directory. */
const CLAUDE_PLUGIN_URL = "https://claude.ai/plugins/id/00ad3ce7-441a-4cfb-9052-5656e4570302%40anthropic-plugin-directory";

export const AgentsPage: FC<{ locale: Locale; user: SessionUser; mcpUrl: string; spaces: SpaceSummary[] }> = ({ locale, user, mcpUrl, spaces }) => {
  const m = messagesFor(locale).agents;
  const copy = messagesFor(locale).spaces.copy;
  const first = spaces[0];
  const spaceUrl = (id: string) => `${mcpUrl}/spaces/${id}`;
  return (
    <Layout locale={locale} title={m.title} user={user} page="agents" nav={{ spaces, current: "agents" }}>
      <div class="stack" style="max-width:860px">
        <div class="page-head"><h1>{m.title}</h1></div>
        <div class="cols">
          <section class="card stack-sm main" style="flex-basis:320px">
            <strong>{m.allSpaces}</strong>
            <div class="copybox"><code>{mcpUrl}</code><button type="button" class="btn sm" data-copy={mcpUrl}>{copy}</button></div>
          </section>
          {first ? (
            <section class="card stack-sm side">
              <strong>{m.oneSpace}</strong>
              <select class="input sm" id="agent-space" aria-label={m.spaceLabel} data-mcp-base={`${mcpUrl}/spaces/`}>
                {spaces.map((s) => <option value={s.id}>{s.name}</option>)}
              </select>
              <div class="copybox"><code id="agent-space-url">{spaceUrl(first.id)}</code><button type="button" class="btn sm" id="agent-space-copy" data-copy={spaceUrl(first.id)}>{copy}</button></div>
            </section>
          ) : null}
        </div>
        <div class="chips">{m.clients.map((c) => <span class="pill">{c}</span>)}</div>
        {/* The plugin connects to App Space, not to feed.* or machine.*. */}
        {SITE === "app" ? (
          <section class="card row" style="gap:16px;flex-wrap:wrap;justify-content:space-between">
            <div class="stack-sm" style="flex:1 1 320px">
              <strong>{m.plugin.title}</strong>
              <span class="small muted">{m.plugin.body}</span>
            </div>
            <a class="btn sm secondary" href={CLAUDE_PLUGIN_URL} target="_blank" rel="noopener">{m.plugin.link} ↗</a>
          </section>
        ) : null}
        <h2 class="group-title">{m.connected}</h2>
        <section class="card flush">
          <div id="connections" class="list"><div class="list-empty">{messagesFor(locale).space.loading}</div></div>
        </section>
      </div>
    </Layout>
  );
};

/** "12.3 MB", in the viewer's number format. */
function formatBytes(bytes: number, locale: Locale): string {
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  // From 1023.5 on it would round to "1,024 MB".
  while (value >= 1023.5 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toLocaleString(locale, { maximumFractionDigits: value < 10 ? 1 : 0 })} ${units[unit]}`;
}

/** This month's bill at the draft prices: one line per meter, nothing charged yet. */
const usdFormat = (locale: Locale) => (n: number, digits = 2) =>
  n.toLocaleString(locale, { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol", minimumFractionDigits: digits, maximumFractionDigits: digits });

/**
 * This month's bill at the draft prices: one line per meter, nothing charged yet. For all the
 * user's spaces: with the starter credit and what each owned space cost. For one space: its lines only.
 */
const BillCard: FC<{ locale: Locale; month: string; lines: BillLine[]; totalUsd: number; space?: SpaceSummary; hourly: boolean; pro: boolean; account?: { bill: Bill; bySpace: { space: SpaceSummary; totalUsd: number }[]; deletedUsd: number } }> = ({
  locale,
  month,
  lines,
  totalUsd,
  space,
  hourly,
  pro,
  account,
}) => {
  const m = messagesFor(locale).usage;
  const usd = usdFormat(locale);
  const amount = (n: number) => (n > 0 && n < 0.005 ? `< ${usd(0.01)}` : usd(n));
  const quantity = (item: BillItem, n: number) => {
    const digits = item === "storage" ? 3 : item === "run_seconds" ? 1 : 0;
    // Something, but less than the last digit shown: not "0" next to an amount.
    if (n > 0 && n < 10 ** -digits / 2) return `< ${(10 ** -digits).toLocaleString(locale)}`;
    return n.toLocaleString(locale, { maximumFractionDigits: digits });
  };
  const grants = account?.bill.credit.grants ?? [];
  const onlyStarter = grants.length <= 1 && grants.every((g) => g.reason === "starter");
  const monthName = new Date(`${month}-01T00:00:00Z`).toLocaleDateString(locale, { timeZone: "UTC", year: "numeric", month: "long" });
  return (
    <section class="card stack-sm" id="bill">
      <h2>{space ? m.billSpaceTitle(space.name, monthName) : m.billTitle(monthName)}</h2>
      <p class="small muted" style="margin:0">{pro ? m.billProIntro : space ? m.billSpaceIntro : m.billIntro}{hourly ? ` ${m.billHourly}` : ""}</p>
      <table class="usage-table bill-table num">
        <thead><tr><th>{m.billItem}</th><th>{m.billUsed}</th><th class="bill-price">{m.billPrice}</th><th>{m.billAmount}</th></tr></thead>
        <tbody>
          {lines.map((line) => {
            const price = line.price;
            return (
              <tr data-item={line.item}>
                <td>{m.billItems[line.item]}</td>
                <td>{quantity(line.item, line.used)}</td>
                <td class="bill-price">{price ? m.billPer(usd(price.usd, price.usd < 0.01 ? 3 : 2), price.per.toLocaleString(locale)) : m.billNotCharged}</td>
                <td>{price ? amount(line.amountUsd) : ""}</td>
              </tr>
            );
          })}
        </tbody>
        <tfoot><tr><th>{m.billTotal}</th><th></th><th class="bill-price"></th><th>{amount(totalUsd)}</th></tr></tfoot>
      </table>
      {account ? (
        <>
          {account.bySpace.length ? (
            <div class="bill-spaces" id="bill-spaces">
              <h3 class="small muted">{m.billBySpace}</h3>
              {account.bySpace.map(({ space: s, totalUsd: spent }) => (
                <a class="spread small" href={`/usage?space=${s.id}`}>
                  <span class="bill-space-name"><SpaceBadge type={s.type} icon={s.icon} size={14} />{s.name}</span>
                  <span class="num">{amount(spent)}</span>
                </a>
              ))}
              {account.deletedUsd >= 0.005 ? (
                <div class="spread small muted"><span>{m.billDeletedSpaces}</span><span class="num">{amount(account.deletedUsd)}</span></div>
              ) : null}
            </div>
          ) : null}
          {!pro && account.bill.otherProductsUsd >= 0.005 ? (
            <div class="spread small muted" id="bill-other"><span>{m.billOtherProducts}</span><span class="num">{amount(account.bill.otherProductsUsd)}</span></div>
          ) : null}
          {pro ? null : <div class={account.bill.owedUsd > 0 ? "bill-credit over" : "bill-credit"}>
            <div class="spread small">
              <span>{onlyStarter ? m.billCredit(usd(account.bill.credit.grantedUsd)) : m.billCreditTotal(usd(account.bill.credit.grantedUsd))}</span>
              <span class="num">{m.billCreditLeft(usd(account.bill.credit.leftUsd))}</span>
            </div>
            {onlyStarter ? null : (
              <ul class="bill-grants small muted" id="bill-grants">
                {account.bill.credit.grants.map((g) => (
                  <li class="spread">
                    <span>{g.reason === "starter" ? m.billGrantStarter : g.reason} · {new Date(g.at).toLocaleDateString(locale, { timeZone: "UTC", year: "numeric", month: "short", day: "numeric" })}</span>
                    <span class="num">{usd(g.amountUsd)}</span>
                  </li>
                ))}
              </ul>
            )}
            <span class="usage-meter" aria-hidden="true"><i style={`width:${account.bill.credit.grantedUsd > 0 ? Math.min(100, (account.bill.credit.usedUsd / account.bill.credit.grantedUsd) * 100) : 100}%`}></i></span>
            <span class={account.bill.owedUsd > 0 ? "small bill-credit-note" : "small muted bill-credit-note"}>
              {account.bill.owedUsd > 0 ? m.billOwed(amount(account.bill.owedUsd)) : m.billCreditNote}
            </span>
          </div>}
        </>
      ) : null}
    </section>
  );
};

/** Amounts of credit to choose from, in dollars. */
const TOP_UPS = [10, 25, 50, 100];

/** Buying Pro or credit, and what is paid for now. Forms: public/app.js sends the browser to Stripe. */
const PlanPayments: FC<{ locale: Locale; plan: PlanView; payments: Payments; paid: string | undefined }> = ({ locale, plan, payments, paid }) => {
  const m = messagesFor(locale).usage;
  const usd = usdFormat(locale);
  const price = (money: number) => usd(money / 1e6, money % 1e6 ? 2 : 0);
  const { subscription, portal, pro, topUp } = payments;
  const isPro = plan.plan === "pro";
  const day = subscription ? new Date(subscription.until).toLocaleDateString(locale, { timeZone: "UTC", year: "numeric", month: "long", day: "numeric" }) : "";
  const manage = portal ? <button type="submit" class="btn secondary" form="portal">{m.payManage}</button> : null;
  return (
    <div class="stack-sm" id="payments">
      {paid === "topup" ? <p class="small" id="paid" style="margin:0">{m.paidCredit}</p> : paid === "pro" ? <p class="small" id="paid" style="margin:0">{isPro ? m.paidPro : m.paidProSoon}</p> : null}
      {subscription ? (
        <p class={subscription.pastDue ? "small error-text" : "small muted"} id="subscription" style="margin:0">
          {subscription.pastDue ? m.payPastDue : subscription.ends ? m.payEnds(day) : m.payRenews(price(pro[subscription.interval]), subscription.interval, day)}
        </p>
      ) : null}
      <form data-form="checkout" class="stack-sm">
        {isPro ? (
          <div class="form-actions">
            <select name="usd" class="input sm" aria-label={m.payCreditAmount}>
              {TOP_UPS.filter((n) => n * 1e6 >= topUp.min && n * 1e6 <= topUp.max).map((n) => <option value={String(n)}>{usd(n, 0)}</option>)}
            </select>
            <button type="submit" class="btn">{m.payCredit}</button>
            {manage}
          </div>
        ) : (
          <>
            <h3>Pro</h3>
            <p class="small muted" style="margin:0">{m.plans[plan.service].proOffer(price(pro.allowance))}</p>
            <div class="form-actions">
              <button type="submit" class="btn" data-interval="month">{m.payPro(price(pro.month), "month")}</button>
              <button type="submit" class="btn secondary" data-interval="year">{m.payPro(price(pro.year), "year")}</button>
              {manage}
            </div>
          </>
        )}
        <p class="small muted" style="margin:0">{m.payNote} <a href={localizedPath("/terms", locale)}>{m.payTerms}</a></p>
        <p class="status small" role="status"></p>
      </form>
      {portal ? <form data-form="portal" id="portal"><p class="status small" role="status"></p></form> : null}
    </div>
  );
};

/** What the user's plan allows and how much of it is used. */
const PlanCard: FC<{ locale: Locale; month: string; plan: PlanView; payments: Payments | null; paid: string | undefined }> = ({ locale, month, plan, payments, paid }) => {
  const m = messagesFor(locale).usage;
  const p = m.plans[plan.service];
  const usd = usdFormat(locale);
  const num = (n: number) => n.toLocaleString(locale);
  const { pro, items, itemLimit } = plan;
  const rows: { id: string; label: string; used: number; max: number; text: string }[] = [
    ...(pro ? [{ id: "allowance", label: m.planAllowance, used: pro.usedUsd, max: pro.allowanceUsd, text: m.ofQuota(usd(pro.usedUsd), usd(pro.allowanceUsd)) }] : []),
    ...(itemLimit === null ? [] : [{ id: "items", label: p.items, used: items.length, max: itemLimit, text: m.ofQuota(num(items.length), num(itemLimit)) }]),
    ...plan.counts.map(({ id, used, max }) => ({
      id, used, max, label: id === "files" ? p.files : m.planCounts[id],
      text: id === "files" ? m.ofQuota(formatBytes(used, locale), formatBytes(max, locale)) : m.ofQuota(num(used), num(max)),
    })),
  ];
  // The first count is the one that stops the product; the others only stop something new.
  const stops = pro ? (pro.creditUsd > 0 ? 0 : pro.usedUsd / pro.allowanceUsd) : plan.counts[0]!.used / plan.counts[0]!.max;
  const monthName = new Date(`${month}-01T00:00:00Z`).toLocaleDateString(locale, { timeZone: "UTC", year: "numeric", month: "long" });
  return (
    <section class="card stack-sm" id="plan">
      <h2>{pro ? m.planPro(monthName) : m.planFree(monthName)}</h2>
      <p class="small muted" style="margin:0">{pro ? `${p.together} ${m.planProIntro}` : p.freeIntro}</p>
      {stops >= 0.8 ? <p class="small error-text" id="plan-warning" style="margin:0">{pro ? (stops >= 1 ? p.proUsedUp : p.proNearlyUsedUp) : stops >= 1 ? p.freeUsedUp : p.freeNearlyUsedUp}</p> : null}
      <div class="plan-rows">
        {rows.map((row) => (
          <div class={row.used > row.max || (row.used === row.max && row.id !== "items" && row.id !== "schedules") ? "plan-row over" : "plan-row"} data-item={row.id}>
            <div class="spread small"><span>{row.label}</span><span class="num">{row.text}</span></div>
            <span class="usage-meter" aria-hidden="true"><i style={`width:${Math.min(100, (row.used / row.max) * 100)}%`}></i></span>
          </div>
        ))}
        {pro ? <div class="spread small" data-item="credit"><span>{m.planCredit}</span><span class="num">{usd(pro.creditUsd)}</span></div> : null}
      </div>
      {itemLimit !== null && items.length > itemLimit ? (
        <form data-form="keep-items" class="stack-sm" id="keep-items">
          <h3>{p.keepTitle}</h3>
          <p class="small muted" style="margin:0">{p.keepIntro(itemLimit)}</p>
          {items.map((item) => (
            <label class="radio-card">
              <input type="checkbox" name="item" value={item.id} checked={item.runs} />
              {item.name}
            </label>
          ))}
          <p class="status small" role="status"></p>
          <div class="form-actions"><button type="submit" class="btn">{m.keepSave}</button></div>
        </form>
      ) : null}
      {payments ? <PlanPayments locale={locale} plan={plan} payments={payments} paid={paid} /> : null}
    </section>
  );
};

/** Chips to look at all spaces or one. */
const UsageFilter: FC<{ locale: Locale; spaces: SpaceSummary[]; selected: SpaceSummary | null }> = ({ locale, spaces, selected }) => {
  const m = messagesFor(locale).usage;
  if (spaces.length < 2 && !selected) return null;
  return (
    <nav class="usage-filter" aria-label={m.filterLabel}>
      <a class="chip" href="/usage" aria-current={selected ? undefined : "page"}>{m.allSpacesFilter}</a>
      {spaces.map((s) => (
        <a class="chip" href={`/usage?space=${s.id}`} aria-current={selected?.id === s.id ? "page" : undefined}>
          {s.name}
        </a>
      ))}
    </nav>
  );
};

export const UsagePage: FC<{
  locale: Locale;
  user: SessionUser;
  spaces: SpaceSummary[];
  usage: Usage;
  /** null: billing could not be reached. */
  bills: { bill: Bill; spaceBills: Map<string, SpaceBill>; payments: Payments | null } | null;
  /** Only this space, from ?space=. */
  selected: SpaceSummary | null;
  /** What Stripe's page was left after paying for: "pro" or "topup". Anyone can write it in the address. */
  paid?: string | undefined;
}> = ({ locale, user, spaces, usage, bills, selected, paid }) => {
  const m = messagesFor(locale).usage;
  const billCard = () => {
    if (selected && selected.role !== "owner") return <section class="card" id="bill"><p class="small muted" style="margin:0">{m.billNotOwner}</p></section>;
    if (!bills) return <section class="card" id="bill"><p class="small muted" style="margin:0">{m.billUnavailable}</p></section>;
    const { bill, spaceBills, payments } = bills;
    // Free costs nothing: there is no bill, only the plan's limits, which count all apps together.
    if (bill.plan?.plan === "free") return selected ? null : <PlanCard locale={locale} month={bill.month} plan={bill.plan} payments={payments} paid={paid} />;
    const billOf = (s: SpaceSummary) => spaceBills.get(s.id);
    if (selected) return <BillCard locale={locale} month={bill.month} lines={billOf(selected)!.lines} totalUsd={billOf(selected)!.totalUsd} space={selected} hourly={bill.shared} pro={!!bill.plan} />;
    const bySpace = spaces.filter(billOf).map((s) => ({ space: s, totalUsd: billOf(s)!.totalUsd })).sort((a, b) => b.totalUsd - a.totalUsd);
    const deletedUsd = Math.max(0, bill.totalUsd - bySpace.reduce((sum, s) => sum + s.totalUsd, 0));
    return (
      <>
        {bill.plan ? <PlanCard locale={locale} month={bill.month} plan={bill.plan} payments={payments} paid={paid} /> : null}
        <BillCard locale={locale} month={bill.month} lines={bill.lines} totalUsd={bill.totalUsd} hourly={bill.shared} pro={!!bill.plan} account={{ bill, bySpace, deletedUsd }} />
      </>
    );
  };
  const num = (n: number) => n.toLocaleString(locale);
  const runNotes = (scheduled: number, failures: number) => [scheduled ? m.scheduled(num(scheduled)) : "", failures ? m.failed(num(failures)) : ""].filter(Boolean).join(" · ");
  const total = (key: "runs" | "scheduledRuns" | "failures" | "fetches" | "records" | "storageBytes") => usage.spaces.reduce((sum, s) => sum + s[key], 0);
  const shortDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString(locale, { timeZone: "UTC", month: "numeric", day: "numeric" });
  const peak = Math.max(...usage.days.map((d) => d.runs));
  const bySpace = new Map(usage.spaces.map((s) => [s.spaceId, s]));
  // Only apps run code.
  const apps = SITE === "app";
  const tiles = [
    { label: m.runs, value: num(total("runs")), note: runNotes(total("scheduledRuns"), total("failures")) },
    { label: m.fetches, value: num(total("fetches")), note: "" },
  ].slice(apps ? 0 : 2).concat(
    { label: m.records, value: num(total("records")), note: "" },
    { label: m.storage, value: formatBytes(total("storageBytes"), locale), note: selected ? m.now : m.allSpaces },
  );
  return (
    <Layout locale={locale} title={m.title} user={user} page="usage" nav={{ spaces, current: "usage" }}>
      <div class="stack" style="max-width:860px">
        <div class="page-head"><div><h1>{m.title}</h1><p class="sub">{selected ? m.introSpace(selected.name, USAGE_DAYS) : m.intro(USAGE_DAYS)}</p></div></div>
        <UsageFilter locale={locale} spaces={spaces} selected={selected} />
        {billCard()}
        <div class="usage-tiles">
          {tiles.map((tile) => (
            <div class="card usage-tile"><span class="small muted">{tile.label}</span><strong>{tile.value}</strong><span class="small muted">{tile.note}</span></div>
          ))}
        </div>
        {apps ? <section class="card stack-sm">
          <h2>{m.perDay}</h2>
          {peak ? (
            <>
              <div class="usage-peak small muted num">{num(peak)}</div>
              <div class="usage-bars" role="img" aria-label={m.perDay}>
                {usage.days.map((d) => (
                  <span class="usage-day" data-tip={m.runsOn(shortDay(d.day), num(d.runs))}>
                    {d.runs ? <i style={`height:${Math.max(2, (d.runs / peak) * 100)}%`}></i> : null}
                  </span>
                ))}
              </div>
              <div class="spread small muted num"><span>{shortDay(usage.days[0]!.day)}</span><span>{shortDay(usage.days.at(-1)!.day)}</span></div>
              <details class="small">
                <summary>{m.table}</summary>
                <table class="usage-table num">
                  <thead><tr><th>{m.day}</th><th>{m.runs}</th></tr></thead>
                  <tbody>{usage.days.filter((d) => d.runs).reverse().map((d) => <tr><td>{d.day}</td><td>{num(d.runs)}</td></tr>)}</tbody>
                </table>
              </details>
            </>
          ) : (
            <p class="muted" style="margin:0">{m.noRuns}</p>
          )}
        </section> : null}
        {selected ? null : (
          <>
        <h2 class="group-title">{m.bySpace}</h2>
        <section class="card flush">
          <div class="list">
            {spaces.map((s) => {
              const used = bySpace.get(s.id);
              if (!used) return null;
              const notes = runNotes(used.scheduledRuns, used.failures);
              const facts = [
                used.runs ? `${m.runs} ${num(used.runs)}${notes ? ` (${notes})` : ""}` : "",
                used.fetches ? `${m.fetches} ${num(used.fetches)}` : "",
                `${m.records} ${num(used.records)}`,
              ].filter(Boolean);
              const storage = m.ofQuota(formatBytes(used.storageBytes, locale), formatBytes(usage.storageQuotaBytes, locale));
              return (
                <a class="list-row divided" href={`/spaces/${s.id}`}>
                  <SpaceBadge type={s.type} icon={s.icon} />
                  <span class="text">
                    <span class="title">{s.name}</span>
                    <span class="meta">{facts.join(" · ")}</span>
                    <span class="usage-storage">
                      <span class="usage-meter" aria-hidden="true"><i style={`width:${Math.min(100, (used.storageBytes / usage.storageQuotaBytes) * 100)}%`}></i></span>
                      <span class="meta num">{m.storage} {storage}</span>
                    </span>
                  </span>
                </a>
              );
            })}
            {spaces.length ? null : <div class="list-empty">{messagesFor(locale).spaces.empty}</div>}
          </div>
        </section>
          </>
        )}
      </div>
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
    <Layout locale={p.locale} title={m.title} user={p.user} nav={{ spaces: p.spaces, current: "" }} narrow>
      <section class="card stack">
        <p class="small muted">{m.signedInAs(p.user.email)}</p>
        <h1>{m.heading(p.clientName)}</h1>
        {p.clientDomain ? <p>{m.publishedBy} <code>{p.clientDomain}</code></p> : <p class="error-text">{m.unverified}</p>}
        <p>{m.returnedTo} <code>{p.redirectHost}</code>{p.redirectIsLoopback ? m.loopback : ""}.</p>
        <p class="small" style="color:var(--ink-2)">{m.actsAsYou}</p>
        <form method="post" class="stack">
          <input type="hidden" name="handle" value={p.handle} />
          <fieldset>
            <legend>{m.access}</legend>
            <div class="stack-sm">
              <label class="radio-card">
                <input type="radio" name="access" value="root" checked={!p.preselect} />
                {m.allSpaces}
              </label>
              {p.spaces.map((s) => (
                <label class="radio-card">
                  <input type="radio" name="access" value={s.id} checked={p.preselect === s.id} />
                  {m.onlySpace(s.name)}
                </label>
              ))}
            </div>
          </fieldset>
          <div class="form-actions" style="justify-content:flex-end">
            <button type="submit" name="decision" value="deny" class="btn secondary">{m.deny}</button>
            <button type="submit" name="decision" value="approve" class="btn">{m.allow}</button>
          </div>
        </form>
      </section>
    </Layout>
  );
};

export const ReleasesPage: FC<{ locale: Locale; user: SessionUser | null; of?: SiteInfo }> = ({ locale, user, of = site }) => {
  const m = messagesFor(locale).releases;
  const running = appVersion();
  return (
    <Layout locale={locale} title={m.title} description={m.description} path="/releases" of={of} user={user} page="releases">
      <div class="stack" style="max-width:720px">
        <div class="page-head"><div><h1>{m.title}</h1><p class="sub">{m.running(running)}</p></div></div>
        {RELEASES.map((r) => (
          <article class="card release" id={r.version}>
            <h2>
              {r.version} <span class="muted small">· {r.date}</span>
              {r.version === running ? <span class="pill">{m.current}</span> : null}
            </h2>
            <ul>{r.notes[locale].map((note) => <li>{note}</li>)}</ul>
          </article>
        ))}
      </div>
    </Layout>
  );
};

type PolicyProps = { locale: Locale; user: SessionUser | null; of?: SiteInfo };
export const PrivacyPage: FC<PolicyProps> = (props) => <PolicyPage {...props} page="privacy" text={PRIVACY[props.locale]} />;
export const TermsPage: FC<PolicyProps> = (props) => <PolicyPage {...props} page="terms" text={TERMS[props.locale]} />;

const PolicyPage: FC<PolicyProps & { page: "privacy" | "terms"; text: (typeof TERMS)[Locale] }> = ({ locale, user, of = site, page, text: p }) => {
  return (
    <Layout locale={locale} title={p.title} description={p.description} path={`/${page}`} of={of} user={user} page={page}>
      <div class="stack" style="max-width:720px">
        <div class="page-head"><div><h1>{p.title}</h1><p class="sub">{p.updated}</p></div></div>
        <article class="card stack">
          <p>{p.intro}</p>
          {p.sections.map((section) => (
            <section class="stack" id={section.id}>
              <h2>{section.heading}</h2>
              {section.paragraphs.map((text) => <p>{text}</p>)}
            </section>
          ))}
        </article>
      </div>
    </Layout>
  );
};

export const ErrorPage: FC<{ locale: Locale; user?: SessionUser | null; title: string; message: string }> = ({ locale, user, title, message }) => (
  <Layout locale={locale} title={title} user={user ?? null} narrow>
    <section class="card stack"><h1>{title}</h1><p>{message}</p></section>
  </Layout>
);
