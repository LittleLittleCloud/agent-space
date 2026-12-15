/**
 * Finds pages that poll: a timer that calls app.call or app.state again and
 * again to find changes. Every open page then spends a run on every tick, so
 * write_app_file warns the agent and points it to app.onChange.
 *
 * A quick look at the source, not a parser: it follows a timer's callback
 * into functions the page defines by name, a few calls deep. Calls inside
 * nested callbacks (click handlers, .then) are not counted, since they do not
 * run on the tick. setTimeout counts only when it schedules the function it
 * is in again, so a one-off delay such as a search box's debounce is fine.
 */

const APP_READ = /\bapp\s*\.\s*(?:call|state)\s*\(/;
const TIMER = /\b(setInterval|setTimeout)\s*\(/g;
const CALLEE = /(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g;
const MAX_DEPTH = 4;

type Range = { start: number; end: number };

/** The page's inline scripts, joined. */
function scripts(html: string): string {
  const parts: string[] = [];
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (!/\bsrc\s*=/i.test(match[1]!)) parts.push(match[2]!);
  }
  return parts.join("\n;\n");
}

/** The code with comments and the insides of strings blanked out, so brackets and names can be matched by position. */
function mask(code: string): string {
  const out = code.split("");
  let i = 0;
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " ";
  };
  while (i < code.length) {
    const c = code[i]!;
    if (c === "/" && code[i + 1] === "/") {
      const end = code.indexOf("\n", i);
      const stop = end < 0 ? code.length : end;
      blank(i, stop);
      i = stop;
    } else if (c === "/" && code[i + 1] === "*") {
      const end = code.indexOf("*/", i + 2);
      const stop = end < 0 ? code.length : end + 2;
      blank(i, stop);
      i = stop;
    } else if (c === '"' || c === "'" || c === "`") {
      let k = i + 1;
      while (k < code.length && code[k] !== c) k += code[k] === "\\" ? 2 : 1;
      blank(i + 1, Math.min(k, code.length));
      i = k + 1;
    } else {
      i++;
    }
  }
  return out.join("");
}

const PAIRS: Record<string, string> = { "(": ")", "{": "}", "[": "]" };

/** The index just past the bracket that closes the one at `open`. */
function close(src: string, open: number): number {
  const stack: string[] = [];
  for (let i = open; i < src.length; i++) {
    const c = src[i]!;
    if (PAIRS[c]) stack.push(PAIRS[c]);
    else if (c === ")" || c === "}" || c === "]") {
      stack.pop();
      if (!stack.length) return i + 1;
    }
  }
  return src.length;
}

const skipSpace = (src: string, i: number) => {
  while (i < src.length && /\s/.test(src[i]!)) i++;
  return i;
};

/**
 * The function literal that starts at `at` (function ..., async ..., (...) => ..., x => ...),
 * as the range of its whole text and of its body; null if none starts there.
 */
function literal(src: string, at: number): { whole: Range; body: Range } | null {
  let i = skipSpace(src, at);
  const start = i;
  if (src.startsWith("async", i) && !/[\w$]/.test(src[i + 5] ?? "")) i = skipSpace(src, i + 5);
  if (src.startsWith("function", i) && !/[\w$]/.test(src[i + 8] ?? "")) {
    const params = src.indexOf("(", i);
    if (params < 0) return null;
    const brace = skipSpace(src, close(src, params));
    if (src[brace] !== "{") return null;
    const end = close(src, brace);
    return { whole: { start, end }, body: { start: brace + 1, end: end - 1 } };
  }
  let afterParams: number;
  if (src[i] === "(") afterParams = close(src, i);
  else {
    const name = /^[A-Za-z_$][\w$]*/.exec(src.slice(i, i + 64));
    if (!name) return null;
    afterParams = i + name[0].length;
  }
  const arrow = skipSpace(src, afterParams);
  if (!src.startsWith("=>", arrow)) return null;
  const bodyStart = skipSpace(src, arrow + 2);
  if (src[bodyStart] === "{") {
    const end = close(src, bodyStart);
    return { whole: { start, end }, body: { start: bodyStart + 1, end: end - 1 } };
  }
  // An expression body: up to the first , ; or closing bracket at its own depth, or the end of the line.
  let depth = 0;
  let k = bodyStart;
  for (; k < src.length; k++) {
    const c = src[k]!;
    if (PAIRS[c]) depth++;
    else if (c === ")" || c === "}" || c === "]") {
      if (!depth) break;
      depth--;
    } else if (!depth && (c === "," || c === ";" || c === "\n")) break;
  }
  return { whole: { start, end: k }, body: { start: bodyStart, end: k } };
}

/** Functions the page defines by name: function f() {}, const f = function () {}, const f = () => {}. */
function definitions(src: string): Map<string, Range[]> {
  const defs = new Map<string, Range[]>();
  const add = (name: string, body: Range) => defs.set(name, [...(defs.get(name) ?? []), body]);
  for (const match of src.matchAll(/\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/g)) {
    const found = literal(src, match.index!);
    if (found) add(match[1]!, found.body);
  }
  for (const match of src.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*/g)) {
    const found = literal(src, match.index! + match[0].length);
    if (found) add(match[1]!, found.body);
  }
  return defs;
}

/** The body's own code: nested function literals (callbacks) blanked out. */
function own(src: string, body: Range): string {
  const text = src.slice(body.start, body.end).split("");
  const starts = /\bfunction\b|\basync\b|\(|[A-Za-z_$][\w$]*\s*=>/g;
  const part = src.slice(body.start, body.end);
  let match: RegExpExecArray | null;
  while ((match = starts.exec(part))) {
    const found = literal(src, body.start + match.index);
    if (!found || found.whole.end <= body.start + match.index) continue;
    const end = Math.min(found.whole.end, body.end) - body.start;
    for (let k = match.index; k < end; k++) if (text[k] !== "\n") text[k] = " ";
    starts.lastIndex = end;
  }
  return text.join("");
}

/** Whether running `body` reaches app.call or app.state; `seen` collects the named functions it goes through. */
function reaches(src: string, defs: Map<string, Range[]>, body: Range, seen: Set<string>, depth = 0): boolean {
  const code = own(src, body);
  if (APP_READ.test(code)) return true;
  if (depth >= MAX_DEPTH) return false;
  let found = false;
  for (const match of code.matchAll(CALLEE)) {
    const name = match[1]!;
    if (seen.has(name) || !defs.has(name)) continue;
    seen.add(name);
    for (const inner of defs.get(name)!) if (reaches(src, defs, inner, seen, depth + 1)) found = true;
  }
  return found;
}

/** The innermost named function whose body holds `at`. */
function enclosing(defs: Map<string, Range[]>, at: number): string | null {
  let best: { name: string; size: number } | null = null;
  for (const [name, bodies] of defs) {
    for (const body of bodies) {
      const size = body.end - body.start;
      if (body.start <= at && at < body.end && (!best || size < best.size)) best = { name, size };
    }
  }
  return best?.name ?? null;
}

/** The timers in a page that look like polling, each as the line of code that starts it. */
export function findPolling(html: string): string[] {
  const code = scripts(html);
  const src = mask(code);
  const defs = definitions(src);
  const found: string[] = [];
  for (const match of src.matchAll(TIMER)) {
    const kind = match[1]!;
    const argAt = match.index! + match[0].length;
    const seen = new Set<string>();
    let reached = false;
    const inline = literal(src, argAt);
    if (inline) {
      reached = reaches(src, defs, inline.body, seen);
    } else {
      const name = /^\s*([A-Za-z_$][\w$]*)\s*[,)]/.exec(src.slice(argAt, argAt + 80))?.[1];
      if (name && defs.has(name)) {
        seen.add(name);
        reached = defs.get(name)!.some((body) => reaches(src, defs, body, seen));
      }
    }
    if (!reached) continue;
    if (kind === "setTimeout") {
      // A one-off delay is fine; a timeout that starts the function it is in again is a loop.
      const around = enclosing(defs, match.index!);
      if (!around || !seen.has(around)) continue;
    }
    const lineStart = code.lastIndexOf("\n", match.index!) + 1;
    const lineEnd = code.indexOf("\n", match.index!);
    found.push(code.slice(lineStart, lineEnd < 0 ? undefined : lineEnd).trim().slice(0, 120));
  }
  return found;
}

/** What write_app_file tells the agent about a page that polls, or null. */
export function pollingWarning(html: string): string | null {
  const timers = findPolling(html);
  if (!timers.length) return null;
  return (
    `This page looks like it polls: ${timers.map((t) => `\`${t}\``).join(", ")} calls app.call or app.state on a timer. ` +
    "Every open page then spends a run on every tick (each app.call counts towards the app's runs a day), and a page left open uses them up. " +
    "Remove the timer and pass your render function to app.onChange instead: it runs within about a second after anyone changes the state, and not otherwise."
  );
}
