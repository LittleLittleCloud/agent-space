import { env as workerEnv } from "cloudflare:workers";
import { raw } from "hono/html";
import type { FC } from "hono/jsx";

import type { Env } from "./env";
import { LOCALES, type Locale } from "./i18n";
import { SITE, type SiteInfo, brandOf, site } from "./sites";

const env = workerEnv as unknown as Env;

/** The machine site's own public pages. */
export const MACHINE_PATHS = [
  "/pricing",
  "/add-computer-use-to-any-agent",
  "/use-cases/claude",
  "/use-cases/chatgpt",
  "/use-cases/cursor",
  "/use-cases/codex",
  "/use-cases/muse",
  "/use-cases/kelivo",
  "/compare/desktop-commander",
  "/compare/mcp-desk",
  "/compare/local-vs-remote-mcp",
];

/**
 * Public pages have one URL per language: English at the plain path, Chinese under /zh. The plain path
 * also sends people whose choice (cookie) or browser is Chinese on to /zh; crawlers, which send neither,
 * get English there. Everything behind sign-in keeps one URL and follows the viewer.
 */
export const PUBLIC_PATHS: string[] = ["/", ...(SITE === "machine" ? MACHINE_PATHS : []), "/releases", "/privacy", "/terms"];

const PREFIX: Record<Locale, string> = { en: "", "zh-CN": "/zh" };
/** hreflang values: "zh" covers every Chinese reader, not only zh-CN. */
const HREFLANG: Record<Locale, string> = { en: "en", "zh-CN": "zh" };

/** The address of a public page in one language. */
export const localizedPath = (path: string, locale: Locale) => (path === "/" ? PREFIX[locale] || "/" : PREFIX[locale] + path);

/** The same page in another language; pages that aren't public have a single address. */
export function switchLocale(pathAndSearch: string, locale: Locale): string {
  const [, path = "/", rest = ""] = /^([^?#]*)(.*)$/.exec(pathAndSearch) ?? [];
  const publicPath = PUBLIC_PATHS.find((p) => LOCALES.some((l) => localizedPath(p, l) === path));
  return publicPath ? localizedPath(publicPath, locale) + rest : pathAndSearch;
}

const absolute = (path: string, of: SiteInfo) => new URL(path, of.origin).toString();

/** Alternates of a public page, plus x-default: the plain path, which picks the language. */
const alternates = (path: string, of: SiteInfo) => [
  ...LOCALES.map((l) => ({ hreflang: HREFLANG[l], href: absolute(localizedPath(path, l), of) })),
  { hreflang: "x-default", href: absolute(path, of) },
];

/** Head tags for search engines and link previews. Without a public `path`, the page is kept out of search. */
export const SeoTags: FC<{ locale: Locale; title: string; description?: string | undefined; path?: string | undefined; of?: SiteInfo | undefined }> = ({ locale, title, description, path, of = site }) => {
  if (!path) return <meta name="robots" content="noindex" />;
  const url = absolute(localizedPath(path, locale), of);
  return (
    <>
      {/* Previews and local runs are copies of the real pages. */}
      {env.APP_ENVIRONMENT !== "production" ? <meta name="robots" content="noindex" /> : null}
      <link rel="canonical" href={url} />
      {alternates(path, of).map((a) => <link rel="alternate" hreflang={a.hreflang} href={a.href} />)}
      {description ? <meta name="description" content={description} /> : null}
      <meta property="og:title" content={title} />
      {description ? <meta property="og:description" content={description} /> : null}
      <meta property="og:url" content={url} />
      <meta property="og:site_name" content={brandOf(locale, of)} />
      <meta property="og:type" content="website" />
      <meta property="og:locale" content={locale.replace("-", "_").replace(/^en$/, "en_US")} />
      <meta property="og:image" content={absolute(of.ogImage[locale], of)} />
      <meta property="og:image:width" content="1200" />
      <meta property="og:image:height" content="630" />
      <meta name="twitter:card" content="summary_large_image" />
      {path === "/" ? (
        <script type="application/ld+json">
          {raw(JSON.stringify({ "@context": "https://schema.org", "@type": "WebSite", name: brandOf(locale, of), url }).replace(/</g, "\\u003c"))}
        </script>
      ) : null}
    </>
  );
};

/** /robots.txt. In production, Cloudflare may put its own content-signal comments above it. */
export const robotsTxt = (of = site) => `User-agent: *\nDisallow: /api/\nDisallow: /locale/\n\nSitemap: ${absolute("/sitemap.xml", of)}\n`;

/** /sitemap.xml: every public page in every language, each with its alternates. */
export function sitemapXml(of = site): string {
  const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
  const urls = PUBLIC_PATHS.flatMap((path) => {
    const links = alternates(path, of).map((a) => `    <xhtml:link rel="alternate" hreflang="${a.hreflang}" href="${escape(a.href)}"/>`).join("\n");
    return LOCALES.map((l) => `  <url>\n    <loc>${escape(absolute(localizedPath(path, l), of))}</loc>\n${links}\n  </url>`);
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls.join("\n")}\n</urlset>\n`;
}
