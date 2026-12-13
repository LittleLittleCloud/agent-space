import type { Env } from "../../env";

/** What a page puts in its HTML to get the platform's look. Pages without it are left as their author wrote them. */
export const STYLE_TAG = '<meta name="app-style" content="platform">';
const WANTS_STYLE = /<meta\s+name=["']?app-style["']?\s+content=["']?platform["']?\s*\/?>/i;

/** The site's own stylesheet, so apps look like the rest of it and follow when it changes; then what only app pages need. */
const SHEETS = ["/styles.css", "/app-page.css"];

/** The stylesheets as a <style> element, or "" if the page did not ask. Inlined, because the page's policy lets it load nothing. */
export async function platformStyle(env: Env, page: string): Promise<string> {
  if (!WANTS_STYLE.test(page)) return "";
  const sheets = await Promise.all(
    SHEETS.map(async (path) => {
      const res = await env.ASSETS.fetch(new URL(path, env.APP_URL));
      if (!res.ok) throw new Error(`${path}: ${res.status}`);
      return res.text();
    }),
  );
  return `<style>${sheets.join("\n")}</style>\n`;
}

/** For the agent guide: how to use it, then a page that does. Every class named here must exist in SHEETS (checked in test/app.spec.ts). */
export const STYLE_GUIDE = [
  `Look: put ${STYLE_TAG} in index.html and the page gets this site's own stylesheet: fonts, colors, dark mode and components. Always use it for a new page, and offer it when you change a page that lacks it. Write your own CSS only for what is missing, with its variables instead of fixed colors, sizes or fonts: --bg, --surface, --sunken, --ink, --ink-2, --muted, --line, --line-soft, --accent, --accent-soft, --accent-strong, --danger, --danger-soft, --radius-lg, --radius, --radius-sm. Your <style> comes after it and wins.`,
  'Its classes. Layout: content (the page\'s <main>), stack and stack-sm (column with gaps), row, spread, cols with main and side (two columns on wide screens), page-head with sub. Boxes: card (one per topic), card flush (around a list or table), card-head. Lists: list, list-row divided with text > title + meta, list-group (heading), list-empty. Numbers: figure (the main one), facts > fact > label + value, amount in / amount out, num, bars > bar > label span, track > i, num. Controls: btn (also secondary, soft, ghost, danger, sm, block), icon-btn, fab with btn (floating main action), seg (buttons with aria-pressed; also for tabs: at most 4 or 5 with short labels, and leave its layout as it is, it fits itself to the screen), chip, chip ok, pill. Forms: form-grid, field (a <label> around its input), input, form-actions, error-text. Also table-wrap > table (r aligns right), <dialog class="sheet"> > sheet-body > sheet-head, toast-host > toast, small, muted, skeleton (give it a height).',
  `Page example: <!doctype html>${STYLE_TAG}<title>Expenses</title><main class="content stack"><div class="page-head"><h1>Expenses</h1></div><section class="card stack-sm"><span class="small muted">This month</span><div class="figure" id="total"><div class="skeleton" style="height:38px"></div></div></section><section class="card flush"><div class="card-head"><h2>Recent</h2></div><div class="list" id="list"><div class="skeleton" style="height:56px;margin:10px 18px"></div></div></section></main><button class="btn fab" id="add">Add</button>. A row: <div class="list-row divided"><span class="text"><span class="title">Groceries</span><span class="meta">Today</span></span><span class="amount out">-42.00</span></div>.`,
  "Make it feel finished: show skeletons of the final size, never a \"Loading\" text, and fill them in one go. Read what the first screen needs with one app.state call, or a few in Promise.all, not one after another. On app.onChange update in place without going back to skeletons. Give empty lists a sentence that says what to do, disable a button while its call runs, and show errors next to what failed.",
];
