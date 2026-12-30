import type { FC } from "hono/jsx";
import { raw } from "hono/html";

import type { Locale } from "../../i18n";

import { messagesFor } from "../../i18n/messages";
import { localizedPath } from "../../seo";
import { AccountMenu, Footer, Head, Icon, LangLinks, type LayoutProps, navItems, Scripts, type ShellNav, SpaceSwitcherMenu } from "../../ui";
import { brandOf, site } from "..";
import { machineSiteMessages } from "./messages";

/**
 * Light or dark. The choice (auto, light, dark) lives in localStorage; auto follows the system. This runs
 * first thing in <body>, before anything paints: it puts the resolved scheme on <html data-theme> (what
 * machine.css keys on) and the choice on data-theme-choice (which label the toggle shows), keeps the
 * browser's theme-color in step, and cycles the choice when a [data-theme-toggle] is clicked.
 */
const THEME_SCRIPT = `(function(){var d=document.documentElement,q=matchMedia("(prefers-color-scheme: light)"),K="machine-theme",C=${JSON.stringify(site.themeColor ?? { light: "#f6f7f5", dark: "#0a0e0b" })};
function get(){try{var t=localStorage.getItem(K);return t==="light"||t==="dark"?t:"auto"}catch(e){return"auto"}}
function apply(){var c=get(),r=c==="auto"?(q.matches?"light":"dark"):c;d.dataset.theme=r;d.dataset.themeChoice=c;
document.querySelectorAll('meta[name="theme-color"]').forEach(function(m){m.content=c==="auto"?C[m.media.indexOf("dark")>=0?"dark":"light"]:C[r]})}
apply();q.addEventListener("change",apply);
document.addEventListener("click",function(e){var b=e.target.closest&&e.target.closest("[data-theme-toggle]");if(!b)return;
var n={auto:"light",light:"dark",dark:"auto"}[get()];try{n==="auto"?localStorage.removeItem(K):localStorage.setItem(K,n)}catch(e){}apply()});})();`;

/** Cycles auto → light → dark. Every label is rendered; machine.css shows the one for the current choice. */
const ThemeToggle: FC<{ locale: Locale }> = ({ locale }) => {
  const t = machineSiteMessages[locale].theme;
  return (
    <button type="button" class="theme-toggle" data-theme-toggle title={t.label} aria-label={t.label}>
      <span class="t-auto">◐ {t.auto}</span>
      <span class="t-light">☀ {t.light}</span>
      <span class="t-dark">☾ {t.dark}</span>
    </button>
  );
};

/**
 * The machine site's shell: one terminal window instead of App Space's sidebar. A title bar with the
 * views as tabs, a prompt line that says where you are (and switches spaces), then the page. Phones keep
 * the bottom tab bar. Looks: public/machine/machine.css. Pages inside use the shared components.
 */
export const MachineLayout: FC<LayoutProps> = ({ locale, title, description, path, user, page, nav, narrow, data, children }) => {
  const m = messagesFor(locale);
  const dataAttrs = Object.fromEntries(Object.entries(data ?? {}).map(([k, v]) => [`data-${k}`, v]));
  const brand = (
    <a class="term-brand" href={user ? "/spaces" : localizedPath("/", locale)}>
      <span class="term-lights" aria-hidden="true"><i></i><i></i><i></i></span>
      <span class="term-name">{brandOf(locale)}</span>
    </a>
  );
  if (!user) {
    return (
      <html lang={locale}>
        <Head locale={locale} title={title} description={description} path={path} />
        <body data-page={page ?? ""} class="site-machine plain" {...dataAttrs}>
          <script>{raw(THEME_SCRIPT)}</script>
          <header class="term-bar">
            {brand}
            <span class="term-right">
              <a class="term-link" href={localizedPath("/pricing", locale)}>{machineSiteMessages[locale].pricing}</a>
              <ThemeToggle locale={locale} />
              <LangLinks locale={locale} />
              {page !== "login" ? <a class="btn sm secondary" href="/login">{m.nav.signIn}</a> : null}
            </span>
          </header>
          <main class={`content ${narrow ? "narrow" : ""}`}>{children}</main>
          <Footer locale={locale} />
          <Scripts locale={locale} />
        </body>
      </html>
    );
  }
  const shell: ShellNav = nav ?? { spaces: [], current: "" };
  const items = navItems(locale, shell);
  const hasTabs = Boolean(shell.space) || items.some((item) => item.id === shell.current);
  const who = (user.email.split("@")[0] || "you").toLowerCase();
  const here = items.find((item) => item.id === shell.current && item.id !== "home");
  return (
    <html lang={locale}>
      <Head locale={locale} title={title} description={description} path={path} />
      <body data-page={page ?? ""} class={`site-machine${hasTabs ? " has-tabbar" : ""}`} {...dataAttrs}>
        <script>{raw(THEME_SCRIPT)}</script>
        <div class="term">
          <header class="term-bar">
            {brand}
            <nav class="term-tabs" aria-label={m.nav.mainNav}>
              {items.map((item) => (
                <a href={item.href} aria-current={item.id === shell.current ? "page" : undefined}>{item.label}</a>
              ))}
            </nav>
            <span class="term-right">
              <ThemeToggle locale={locale} />
              <AccountMenu locale={locale} user={user} align="right" />
            </span>
          </header>
          <div class="term-prompt">
            <span class="p-user">{who}@machine-space</span>
            <span class="p-sep">:</span>
            <span class="p-path">
              <a href="/spaces">~/spaces</a>
              {shell.space ? (
                <>
                  /
                  <details class="menu p-space">
                    <summary title={m.nav.switchSpace}>{shell.space.name}<Icon name="chevronDown" size={14} /></summary>
                    <SpaceSwitcherMenu locale={locale} nav={shell} />
                  </details>
                </>
              ) : null}
              {here && shell.space ? `/${here.id}` : null}
            </span>
            <span class="p-dollar">$</span>
            <span class="p-cursor" aria-hidden="true"></span>
          </div>
          <main class={`content ${narrow ? "narrow" : ""}`}>{children}</main>
          <Footer locale={locale} />
        </div>
        {hasTabs ? (
          <nav class="tabbar" aria-label={m.nav.mainNav} style={`--tabs:${items.length}`}>
            {items.map((item) => (
              <a href={item.href} aria-current={item.id === shell.current ? "page" : undefined}><Icon name={item.icon} size={22} />{item.label}</a>
            ))}
          </nav>
        ) : null}
        <Scripts locale={locale} />
      </body>
    </html>
  );
};
