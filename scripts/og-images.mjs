// Draws the link-preview images (og:image, 1200×630) in public/ with a local Chrome:
//   node scripts/og-images.mjs
// CHROME=/path/to/chrome overrides where Chrome is.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const chrome = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const pub = fileURLToPath(new URL("../public/", import.meta.url));

const LIGHT = { bg: "#f6f4ef", ink: "#1c2320", muted: "#5b6661", font: 'Inter, system-ui, -apple-system, "PingFang SC", sans-serif' };
const DARK = { bg: "#0a0e0b", ink: "#e2ebe5", muted: "#7d8b83", font: '"SF Mono", Menlo, "PingFang SC", monospace' };

const SITES = [
  {
    dir: "",
    host: "appspace.littlelittlecloud.com",
    theme: { ...LIGHT, accent: "#2f6f5e" },
    en: ["App Space", "Your agent builds small apps. Everyone uses them.", "Shared apps for a family or a team"],
    zh: ["App Space", "让 Agent 写小应用，\n大家一起用", "一家人、一个团队共用的应用"],
  },
  {
    dir: "project/",
    icon: "icon.svg",
    host: "agentspace.littlelittlecloud.com",
    theme: { ...LIGHT, accent: "#2f6f5e" },
    en: ["Agent Space", "Shared spaces for people and their AI agents.", "App Space · Baby Log · Machine Space"],
    zh: ["Agent Space", "大家和各自的 AI agent，\n共用一个空间", "App Space · 宝宝日志 · Machine Space"],
  },
  {
    dir: "feed/",
    host: "feed.littlelittlecloud.com",
    theme: { ...LIGHT, accent: "#b45309" },
    en: ["Baby Log", "One baby log for everyone who looks after the baby.", "Feeds, diapers, sleep, growth and photos"],
    zh: ["宝宝日志", "照顾宝宝的人，\n共用一本宝宝日志", "喂奶、尿布、睡眠、生长和照片"],
  },
  {
    dir: "machine/",
    host: "machine.littlelittlecloud.com",
    theme: { ...DARK, accent: "#4ade80" },
    en: ["Machine Space", "Lend your computer to your agents.", "macOS, Linux and Windows"],
    zh: ["Machine Space", "把你的电脑\n借给 agent 用", "支持 macOS、Linux 和 Windows"],
  },
];

const out = mkdtempSync(join(tmpdir(), "og-"));
for (const site of SITES) {
  const icon = readFileSync(join(pub, site.icon ?? `${site.dir}icon.svg`), "utf8");
  const t = site.theme;
  for (const [lang, htmlLang] of [["en", "en"], ["zh", "zh-CN"]]) {
    const [name, heading, line] = site[lang];
    const page = join(out, "page.html");
    writeFileSync(
      page,
      `<!doctype html><html lang="${htmlLang}"><meta charset="utf-8"><style>
*{box-sizing:border-box;margin:0}
body{width:1200px;height:630px;padding:72px 80px;background:${t.bg};color:${t.ink};font-family:${t.font};display:flex;flex-direction:column;border-bottom:16px solid ${t.accent}}
.top{display:flex;align-items:center;gap:24px;font-size:40px;font-weight:600}
.top svg{width:80px;height:80px}
h1{margin:auto 0;font-size:${lang === "zh" ? 84 : 72}px;line-height:1.2;font-weight:700;letter-spacing:-.02em;white-space:pre-line;text-wrap:balance}
.foot{display:flex;justify-content:space-between;font-size:28px;color:${t.muted}}
</style><div class="top">${icon}${name}</div><h1>${heading}</h1><div class="foot"><span>${line}</span><span>${site.host}</span></div></html>`,
    );
    const file = join(pub, site.dir, `og-${lang}.png`);
    execFileSync(chrome, ["--headless=new", "--hide-scrollbars", "--force-device-scale-factor=1", "--window-size=1200,630", `--user-data-dir=${join(out, "profile")}`, `--screenshot=${file}`, `file://${page}`], { stdio: "ignore", timeout: 60_000 });
    console.log(file);
  }
}
