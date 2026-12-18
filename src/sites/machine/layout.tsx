import type { FC } from "hono/jsx";

import { messagesFor } from "../../i18n/messages";
import { AccountMenu, Footer, Head, Icon, LangLinks, type LayoutProps, navItems, Scripts, type ShellNav, SpaceSwitcherMenu } from "../../ui";
import { brandOf } from "..";

/**
 * The machine site's shell: one terminal window instead of Agent Space's sidebar. A title bar with the
 * views as tabs, a prompt line that says where you are (and switches spaces), then the page. Phones keep
 * the bottom tab bar. Looks: public/machine/machine.css. Pages inside use the shared components.
 */
export const MachineLayout: FC<LayoutProps> = ({ locale, title, description, user, page, nav, narrow, data, children }) => {
  const m = messagesFor(locale);
  const dataAttrs = Object.fromEntries(Object.entries(data ?? {}).map(([k, v]) => [`data-${k}`, v]));
  const brand = (
    <a class="term-brand" href={user ? "/spaces" : "/"}>
      <span class="term-lights" aria-hidden="true"><i></i><i></i><i></i></span>
      <span class="term-name">{brandOf(locale)}</span>
    </a>
  );
  if (!user) {
    return (
      <html lang={locale}>
        <Head locale={locale} title={title} description={description} />
        <body data-page={page ?? ""} class="site-machine plain" {...dataAttrs}>
          <header class="term-bar">
            {brand}
            <span class="term-right">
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
      <Head locale={locale} title={title} description={description} />
      <body data-page={page ?? ""} class={`site-machine${hasTabs ? " has-tabbar" : ""}`} {...dataAttrs}>
        <div class="term">
          <header class="term-bar">
            {brand}
            <nav class="term-tabs" aria-label={m.nav.mainNav}>
              {items.map((item) => (
                <a href={item.href} aria-current={item.id === shell.current ? "page" : undefined}>{item.label}</a>
              ))}
            </nav>
            <span class="term-right">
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
