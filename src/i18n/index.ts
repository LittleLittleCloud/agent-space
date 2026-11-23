/**
 * Platform i18n.
 *
 * Two locales, two scopes:
 * - the *viewer* locale (cookie, then Accept-Language) drives everything a
 *   person reads in the web app: pages, the consent page, sign-in emails;
 * - the *space* locale (`space.locale`) drives text the whole space shares:
 *   activity lines, push notifications, invitation emails.
 * Agent-facing text (tool descriptions, result data) stays locale-neutral;
 * agents answer in the user's language themselves.
 */

export const LOCALES = ["zh-CN", "en"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "en";
export const LOCALE_COOKIE = "locale";

/** One value per locale; the type system makes sure no locale is missing. */
export type Localized<T> = Record<Locale, T>;

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

/** Maps a BCP 47 tag ("zh-Hans-CN", "en-GB", "zh") to a supported locale, if any. */
export function matchLocale(tag: string): Locale | null {
  const lower = tag.trim().toLowerCase();
  if (!lower || lower === "*") return null;
  if (lower.startsWith("zh")) return "zh-CN";
  if (lower.startsWith("en")) return "en";
  return null;
}

/** Picks the best supported locale from an Accept-Language header, honoring q-values. */
export function fromAcceptLanguage(header: string | null | undefined): Locale | null {
  if (!header) return null;
  const ranked = header
    .split(",")
    .map((part, index) => {
      const [tag = "", ...params] = part.split(";");
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      return { tag, q: q ? Number(q.slice(2)) || 0 : 1, index };
    })
    .filter((r) => r.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index);
  for (const { tag } of ranked) {
    const locale = matchLocale(tag);
    if (locale) return locale;
  }
  return null;
}

function cookieValue(header: string | null | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}

/** The viewer's locale: an explicit choice (cookie) wins, then the browser's languages. */
export function localeFromHeaders(headers: Headers): Locale {
  const chosen = cookieValue(headers.get("cookie"), LOCALE_COOKIE);
  if (isLocale(chosen)) return chosen;
  return fromAcceptLanguage(headers.get("accept-language")) ?? DEFAULT_LOCALE;
}

/** Fills {name} placeholders. */
export function format(template: string, vars: Record<string, string | number> = {}): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => (key in vars ? String(vars[key]) : match));
}
