// Machine space type: the computers in the space, pairing new ones, and the settings each computer chose (read-only here).
// Loaded by public/space.js; strings come from src/spaces/machine/ui-messages.ts.
import { $, MINUTE, ago, api, confirmDialog, esc, icon, openSheet, t, th, toast, toastError } from "../lib.js";

const m = (key, vars) => t(`types.machine.${key}`, vars);
const mh = (key, vars) => th(`types.machine.${key}`, vars);

export function setup(ctx) {
  ctx.setSubtitle(m("title"));
}

const timeOf = (ms) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function stateOf(machine) {
  if (!machine.paired) {
    const expired = !machine.pairingExpiresAt || machine.pairingExpiresAt < Date.now();
    return { tone: "", label: expired ? mh("expired") : mh("waiting") };
  }
  if (machine.online) return { tone: "on", label: mh("online") };
  const seen = machine.lastSeenAt ? ` · ${mh("lastSeen", { when: ago((Date.now() - machine.lastSeenAt) / MINUTE) })}` : "";
  return { tone: "off", label: mh("offline") + seen };
}

/** True when version a is older than b ("0.8.1" < "0.9.0"); a pre-release such as "0.0.0-dev" counts as older. */
export function olderVersion(a, b) {
  if (!a || !b) return false;
  const parts = (v) => v.split("-")[0].split(".").map((n) => Number.parseInt(n, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return a.includes("-") && !b.includes("-");
}

function machineCard(machine, canManage, connector, all = []) {
  const state = stateOf(machine);
  const host = machine.host ? [machine.host.hostname, machine.host.os, machine.host.arch].filter(Boolean).join(" · ") : "";
  const dot = state.tone === "on" ? "var(--ok, #2f9e44)" : "var(--ink-3, #999)";
  // Settings are chosen at the computer (msc set) and reported by msc; the card only shows them.
  const settings = machine.host?.settings ?? machine.settings;
  const direct = settings.backend === "host";
  const windows = /windows/i.test(machine.host?.os ?? "");
  const chip = (title, value, on = false) => `<span class="chip${on ? " ok" : ""}">${title} <strong>${value}</strong></span>`;
  const toggle = (title, on) => chip(title, mh(on ? "on" : "off"), on);
  // Computer and browser use: always in the container in container mode; in host mode turned on only at the
  // computer (msc set computer|browser on). msc reports where.
  // Connectors before computer use existed (0.10) or before the native msc can't say: shown as unknown, not off.
  const knowsCapabilities = Boolean(machine.host?.backends) && !olderVersion(machine.host?.connectorVersion, "0.10.0");
  const capability = (title, where) =>
    !knowsCapabilities
      ? chip(title, mh("unknown"))
      : where === "vm"
        ? chip(title, mh("onInVm"), true)
        : where === "container"
          ? chip(title, mh("onInContainer"), true)
          : where === "host" ? chip(title, mh("onHere"), true) : toggle(title, false);
  const chips = machine.paired
    ? [
        // Host mode with shell off (msc 0.24+) runs no commands: it lends only its screen or browser.
        direct && settings.shell === false
          ? chip(mh("commands"), mh("commandsOff"))
          : chip(mh("commands"), direct ? mh(windows ? "commandsDirectPwsh" : "commandsDirect") : mh("commandsContainer")),
        ...(direct ? [] : [toggle(mh("network"), settings.network), toggle(mh("gpu"), settings.gpu)]),
        ...(machine.host ? [capability(mh("computerUse"), machine.host.computer), capability(mh("browserUse"), machine.host.browser)] : []),
        ...(machine.host?.desktop ? [chip(mh("desktop"), mh("onInContainer"), true)] : []),
      ]
    : [];
  // What the agent can use, by mode: the container's own limits and disk, or the whole computer.
  const gb = (mb) => (mb >= 1000 ? `${Math.round(mb / 100) / 10} GB` : `${mb} MB`);
  const limits = machine.host?.limits;
  const disk = machine.host?.disk;
  const diskParts = disk && limits?.scope === "container"
    ? [["diskImage", disk.imageMb], ["diskHome", disk.homeMb], ["diskFolder", disk.folderMb]].filter(([, v]) => typeof v === "number")
    : [];
  const sizeLine = limits
    ? [
        limits.scope === "host"
          ? mh("sizeHost", { memory: gb(limits.memoryMb), cpus: limits.cpus })
          : mh("sizeContainer", { memory: gb(limits.memoryMb), cpus: limits.cpus, gpu: limits.gpu ? " · GPU" : "" }),
        diskParts.length
          ? mh("diskContainer", { total: gb(diskParts.reduce((sum, [, v]) => sum + v, 0)), parts: diskParts.map(([k, v]) => mh(k, { size: gb(v) })).join(" · ") })
          : limits.scope === "host" && typeof disk?.freeMb === "number" && mh("diskFree", { free: gb(disk.freeMb) }),
      ].filter(Boolean).join(" · ")
    : "";
  // Machines on the same computer (msc 0.27+ instances): they share its memory, CPUs and GPU.
  const key = machine.host?.computerKey;
  const neighbours = key ? all.filter((other) => other.id !== machine.id && other.host?.computerKey === key).map((other) => esc(other.name)) : [];
  const lines = [
    host && esc(host),
    sizeLine,
    neighbours.length && mh("sameComputer", { names: neighbours.join(", ") }),
    machine.host?.workspace && mh("folder", { path: machine.host.workspace }),
    machine.host?.shares?.length
      ? `${mh("shares")} ${machine.host.shares.map((s) => `<code>/shares/${esc(s.name)}</code>${s.write ? "" : ` ${mh("readOnly")}`}`).join(", ")}`
      : machine.paired && canManage && `${mh("sharesHint")} <code>${esc(connector.command)} share &lt;folder&gt;</code>`,
    machine.paired && canManage && machine.host && !machine.host.backends
      ? mh("oldConnector")
      : machine.paired && canManage && olderVersion(machine.host?.connectorVersion, connector.latestVersion)
        && `${mh("updateAvailable", { version: connector.latestVersion })} <code>${esc(connector.command)} update</code>`,
  ].filter(Boolean);
  const removeLabel = esc(`${m("remove")} ${machine.name}`);
  // The remote desktop: every member may watch (container mode).
  const desktop = machine.online && machine.host?.desktop
    ? `<a class="btn sm secondary" href="/spaces/${esc(spaceIdOf())}/desktop?machine=${esc(machine.id)}">${mh("openDesktop")}</a>`
    : "";
  const actions = canManage || desktop
    ? `<div class="row" style="flex:none">
        ${desktop}
        ${canManage && !machine.paired ? `<button type="button" class="btn sm" data-new-code>${mh("newCode")}</button>` : ""}
        ${canManage ? `<button type="button" class="icon-btn plain" data-remove aria-label="${removeLabel}" title="${removeLabel}">${icon("trash", 16)}</button>` : ""}
      </div>`
    : "";
  return `<section class="card stack-sm" data-machine="${esc(machine.id)}" style="padding:14px 18px">
    <div class="spread">
      <div class="row" style="min-width:0;gap:2px 10px"><h2 style="margin:0;min-width:0;overflow-wrap:anywhere">${esc(machine.name)}</h2>
        <span class="small muted"><span aria-hidden="true" style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${dot};margin-right:6px"></span>${state.label}</span></div>
      ${actions}
    </div>
    ${lines.length ? `<div class="small muted" style="line-height:1.6;overflow-wrap:anywhere">${lines.map((line) => `<div>${line}</div>`).join("")}</div>` : ""}
    ${chips.length ? `<div class="row" style="gap:6px">${chips.join("")}</div>` : ""}
  </section>`;
}

const spaceIdOf = () => document.body.dataset.spaceId;

const onWindows = /Win/i.test(navigator.platform || navigator.userAgent);

/** Copy boxes for the macOS/Linux and Windows commands, this browser's platform first (app.js copies [data-copy]). */
function commandBoxes(commands) {
  const boxes = [
    { label: mh("cmdUnix"), command: commands.unix },
    { label: mh("cmdWindows"), command: commands.windows },
  ];
  if (onWindows) boxes.reverse();
  return boxes
    .map((b) => `<p class="small" style="margin:8px 0 4px"><strong>${b.label}</strong></p>
      <div class="copybox wrap"><code>${esc(b.command)}</code><button type="button" class="btn sm" data-copy="${esc(b.command)}">${th("common.copy")}</button></div>`)
    .join("");
}

function downloadLinks(connector) {
  return `<p class="small muted" style="margin:8px 0 0">${mh("downloads")} ${connector.downloads
    .map((d) => `<a href="${esc(d.url)}" rel="nofollow">${esc(d.label)}</a>`)
    .join(" · ")}</p>`;
}

function showPairing(name, pairing) {
  openSheet({
    title: m("pairTitle", { name }),
    body: `<p>${mh("pairIntro")}</p>
      ${commandBoxes(pairing.commands)}
      <p class="small muted">${mh("pairExpires", { time: timeOf(pairing.expiresAt) })}</p>
      <p class="small muted">${mh("pairAfter")}</p>
      ${downloadLinks(pairing.connector)}`,
    submitLabel: m("done"),
  });
}

/** How to start from the computer: install and run `pair`, which shows a code to enter here. */
function connectorCard(connector) {
  return `<section class="card stack-sm"><h2 class="section-title" style="margin:0">${mh("getTitle")}</h2>
    <p class="small muted" style="margin:0">${mh("getBody")}</p>
    ${commandBoxes(connector.install)}
    ${downloadLinks(connector)}
    <p class="small muted" style="margin:0">${mh("getAfter")}</p>
  </section>`;
}

function renderHome(ctx) {
  const { spaceId, you, root } = ctx;
  // Owners and admins manage computers: add, pair, settings, remove.
  const canManage = you.role === "owner" || you.role === "admin";
  root.innerHTML = `<div class="stack" style="max-width:760px">
    <div class="page-head"><div><h1>${mh("title")}</h1><p class="sub">${mh("subtitle")}</p></div>
      ${canManage ? `<button type="button" class="btn" id="m-add">${icon("plus", 18)} ${mh("add")}</button>` : ""}</div>
    <div class="stack" id="m-list"><div class="skeleton" style="height:120px"></div></div>
    <div id="m-connector"></div>
    <section class="card stack-sm"><h2 class="section-title" style="margin:0">${mh("agentsTitle")}</h2><p class="small muted" style="margin:0">${mh("agentsBody")}</p></section>
  </div>`;

  let machines = [];
  let connector = null;
  const refresh = async () => {
    const data = await api(`/api/spaces/${spaceId}/machines`);
    machines = data.machines;
    if (canManage && !connector) {
      $("#m-connector").innerHTML = connectorCard(data.connector);
    }
    connector = data.connector;
    $("#m-list").innerHTML = machines.length
      ? machines.map((machine) => machineCard(machine, canManage, data.connector, machines)).join("")
        // The same for every computer, so it is said once, under the list.
        + (canManage && machines.some((x) => x.paired) ? `<p class="small muted" style="margin:0 4px">${mh("settingsAtComputer")}</p>` : "")
      : `<section class="card list-empty">${mh("none")} ${canManage ? mh("noneOwner") : mh("noneMember")}</section>`;
  };

  $("#m-add")?.addEventListener("click", () =>
    openSheet({
      title: m("addTitle"),
      body: `<label class="field">${mh("nameLabel")}<input name="name" maxlength="40" placeholder="${mh("namePlaceholder")}" /></label>
        <label class="field">${mh("codeLabel")}<input name="code" maxlength="20" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX" /></label>
        <p class="small muted" style="margin:0">${mh("codeHint")}</p>`,
      submitLabel: m("addSubmit"),
      onSubmit: async (form) => {
        const data = new FormData(form);
        const name = data.get("name").trim();
        const code = data.get("code").trim();
        if (code) {
          const added = await api(`/api/spaces/${spaceId}/machines/claim`, { method: "POST", body: name ? { code, name } : { code } });
          await refresh();
          toast(m("claimed", { name: added.name }));
          return;
        }
        if (!name) throw new Error(m("nameOrCode"));
        const pairing = await api(`/api/spaces/${spaceId}/machines`, { method: "POST", body: { name } });
        await refresh();
        showPairing(name, pairing);
      },
    }),
  );

  $("#m-list").addEventListener("click", async (event) => {
    const card = event.target.closest("[data-machine]");
    if (!card) return;
    const machine = machines.find((x) => x.id === card.dataset.machine);
    const path = `/api/spaces/${spaceId}/machines/${machine.id}`;
    try {
      if (event.target.closest("[data-new-code]")) {
        showPairing(machine.name, await api(`${path}/pairing`, { method: "POST", body: {} }));
        await refresh();
      } else if (event.target.closest("[data-remove]")) {
        const ok = await confirmDialog({ title: m("removeTitle", { name: machine.name }), body: m("removeBody"), confirmLabel: m("remove"), danger: true });
        if (!ok) return;
        await api(path, { method: "DELETE", body: {} });
        toast(m("removed", { name: machine.name }));
        await refresh();
      }
    } catch (error) {
      toastError(error);
      await refresh().catch(() => {});
    }
  });

  return { refresh };
}

/**
 * A remote desktop session's socket, shaped like the WebSocket noVNC expects. Every message starts with one byte
 * naming its channel (msc's ContainerDesktop.Channel; the relay passes bytes through): 0 VNC both ways, 1 audio
 * from the computer (PCM s16le mono, DESK_AUDIO_RATE Hz), 2 control to the computer (JSON).
 */
const DESK_AUDIO_RATE = 24000;
class DeskChannel {
  constructor(url, protocols, onAudio) {
    this.binaryType = "arraybuffer";
    this.onopen = null;
    this.onmessage = null;
    this.onclose = null;
    this.onerror = null;
    this._ws = new WebSocket(url, protocols);
    this._ws.binaryType = "arraybuffer";
    this._ws.onopen = (e) => this.onopen?.(e);
    this._ws.onclose = (e) => this.onclose?.(e);
    this._ws.onerror = (e) => this.onerror?.(e);
    this._ws.onmessage = (e) => {
      if (!(e.data instanceof ArrayBuffer) || e.data.byteLength < 1) return;
      const bytes = new Uint8Array(e.data);
      if (bytes[0] === 0) this.onmessage?.({ data: e.data.slice(1) });
      else if (bytes[0] === 1) onAudio(e.data.slice(1));
    };
  }
  get protocol() { return this._ws.protocol; }
  get readyState() { return this._ws.readyState; }
  send(data) { this._sendOn(0, data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength)); }
  close(code, reason) { this._ws.close(code, reason); }
  control(message) { this._sendOn(2, new TextEncoder().encode(JSON.stringify(message))); }
  _sendOn(channel, bytes) {
    if (this._ws.readyState !== WebSocket.OPEN) return;
    const message = new Uint8Array(bytes.length + 1);
    message[0] = channel;
    message.set(bytes, 1);
    this._ws.send(message);
  }
}

/** Plays the audio channel: each chunk is scheduled right after the previous one, a little ahead, without letting the delay grow. */
function deskSpeaker() {
  let context = null;
  let next = 0;
  return {
    start() {
      context ??= new AudioContext();
      return context.resume();
    },
    stop() {
      context?.suspend();
      next = 0;
    },
    play(buffer) {
      if (!context || context.state !== "running") return;
      const samples = new Int16Array(buffer, 0, buffer.byteLength >> 1);
      if (!samples.length) return;
      const audio = context.createBuffer(1, samples.length, DESK_AUDIO_RATE);
      const channel = audio.getChannelData(0);
      for (let i = 0; i < samples.length; i++) channel[i] = samples[i] / 32768;
      const now = context.currentTime;
      // Keep about 150 ms queued, so a chunk that arrives late (measured: 1 in 100 over 230 ms) doesn't cut out;
      // starting over after a dropout, or past 0.6 s behind, catches up.
      if (next < now + 0.02 || next > now + 0.6) next = now + 0.15;
      const source = context.createBufferSource();
      source.buffer = audio;
      source.connect(context.destination);
      source.start(next);
      next += audio.duration;
    },
  };
}

/**
 * The remote desktop of one computer (/spaces/:id/desktop?machine=…): noVNC over the machine's Durable Object.
 * Everyone watches; owners and admins can take over the mouse and keyboard (the agent's computer tool waits).
 * The clipboard syncs with the person who has taken over; the sound plays once a viewer turns it on.
 */
function renderDesktop(ctx) {
  const { spaceId, you, root } = ctx;
  const machineId = new URLSearchParams(location.search).get("machine") ?? "";
  const canControl = you.role === "owner" || you.role === "admin";
  root.innerHTML = `<div class="stack" style="max-width:1320px">
    <div class="page-head"><div><h1 id="d-title">${mh("desktop")}</h1><p class="sub">${mh("desktopIntro")}</p></div>
      <div class="row" style="flex:0 1 auto;gap:8px;flex-wrap:wrap">
        <span class="small muted" id="d-state" role="status">${mh("desktopConnecting")}</span>
        ${canControl ? `<button type="button" class="btn sm" id="d-control" hidden>${mh("desktopTakeOver")}</button>` : ""}
        ${canControl ? `<button type="button" class="btn sm secondary" id="d-kbd-open" hidden disabled>${mh("desktopKeyboard")}</button>` : ""}
        <button type="button" class="btn sm secondary" id="d-sound" aria-pressed="false">${mh("desktopSoundOn")}</button>
        <button type="button" class="btn sm secondary" id="d-clip-toggle" aria-expanded="false" aria-controls="d-clip-panel">${mh("desktopClipboard")}</button>
        <button type="button" class="btn sm secondary" id="d-full">${mh("desktopFullscreen")}</button>
        <button type="button" class="btn sm secondary" id="d-again" hidden>${mh("desktopReconnect")}</button>
      </div></div>
    <section class="card flush" style="overflow:hidden;position:relative"><div id="d-screen" style="position:relative;width:100%;aspect-ratio:16/10;background:#111"></div>
      ${canControl ? `<input id="d-kbd" type="text" aria-label="${mh("desktopKeyboard")}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="enter" style="position:absolute;left:0;bottom:0;width:1px;height:1px;opacity:0;border:0;padding:0;font-size:16px">` : ""}</section>
    <section class="card stack" id="d-clip-panel" hidden>
      <label class="small muted" for="d-clip">${mh("desktopClipboardHint")}</label>
      <textarea id="d-clip" rows="4" style="width:100%;font-family:var(--mono, monospace)"></textarea>
      ${canControl ? `<div class="row"><button type="button" class="btn sm" id="d-clip-send" disabled>${mh("desktopClipboardSend")}</button></div>` : ""}
    </section>
    ${canControl ? "" : `<p class="small muted" style="margin:0 4px">${mh("desktopViewOnly")}</p>`}
  </div>`;
  const state = $("#d-state");
  const controlButton = $("#d-control");
  let rfb = null;
  let channel = null;
  let session = null;
  let controlling = false;
  let soundOn = false;
  const speaker = deskSpeaker();
  const clip = $("#d-clip");
  const clipSend = $("#d-clip-send");
  const soundButton = $("#d-sound");
  // The last text sent to or copied from the remote desktop, so the same text doesn't go back and forth.
  let lastClip = "";

  const setSound = async (on) => {
    soundOn = on;
    soundButton.textContent = on ? m("desktopSoundOff") : m("desktopSoundOn");
    soundButton.setAttribute("aria-pressed", String(on));
    if (on) await speaker.start().catch(() => {});
    else speaker.stop();
    channel?.control({ audio: on });
  };

  // The phone keyboard (touch screens: a canvas never brings it up). A hidden input holds what was typed; each
  // change is sent as the difference to the last one: backspaces for what went, key presses for what came. Text
  // still being composed (an input method) goes once it's done. The input starts with a few spaces, so a
  // backspace on an empty line still registers.
  const kbdButton = $("#d-kbd-open");
  const kbd = $("#d-kbd");
  const KBD_SEED = "        ";
  let kbdLast = KBD_SEED;
  let keysyms = null;
  const KEY = { backspace: 0xff08, enter: 0xff0d, tab: 0xff09 };
  if (kbdButton && matchMedia("(pointer: coarse)").matches) kbdButton.hidden = false;
  const kbdReset = () => {
    kbd.value = KBD_SEED;
    kbdLast = KBD_SEED;
    kbd.setSelectionRange(KBD_SEED.length, KBD_SEED.length);
  };
  const kbdSync = () => {
    if (!rfb || !controlling || !keysyms) return kbdReset();
    const now = kbd.value;
    let same = 0;
    while (same < now.length && same < kbdLast.length && now[same] === kbdLast[same]) same++;
    for (let i = [...kbdLast.slice(same)].length; i > 0; i--) rfb.sendKey(KEY.backspace, "Backspace");
    for (const char of now.slice(same)) {
      if (char === "\n") rfb.sendKey(KEY.enter, "Enter");
      else if (char === "\t") rfb.sendKey(KEY.tab, "Tab");
      else rfb.sendKey(keysyms.lookup(char.codePointAt(0)), null);
    }
    kbdLast = now;
    if (now.length < 4 || now.length > 64) kbdReset();
  };

  // While you have the mouse and keyboard, what you copied on this computer goes along when you click the screen
  // (if the browser already allows reading the clipboard; otherwise, use the panel).
  const offerClipboard = async () => {
    if (!controlling || !rfb || !navigator.clipboard?.readText) return;
    try {
      const allowed = await navigator.permissions?.query({ name: "clipboard-read" });
      if (allowed?.state !== "granted") return;
      const text = await navigator.clipboard.readText();
      if (text && text !== lastClip) {
        lastClip = text;
        rfb.clipboardPasteFrom(text);
      }
    } catch {
      /* not allowed here: the panel still works */
    }
  };

  const setControl = (on) => {
    controlling = on;
    if (rfb) rfb.viewOnly = !on;
    if (controlButton) controlButton.textContent = on ? m("desktopHandBack") : m("desktopTakeOver");
    if (clipSend) clipSend.disabled = !on;
    if (kbdButton) kbdButton.disabled = !on;
    if (!on) kbd?.blur();
    state.textContent = on ? m("desktopControlling") : m("desktopWatching");
    // Without scrolling the page: the canvas fills it.
    if (on) rfb?.focus({ preventScroll: true });
  };

  const connect = async () => {
    $("#d-again").hidden = true;
    state.textContent = m("desktopConnecting");
    try {
      const { machines } = await api(`/api/spaces/${spaceId}/machines`);
      const machine = machines.find((x) => x.id === machineId);
      if (!machine) throw new Error(m("desktopNoMachine"));
      $("#d-title").textContent = m("desktopTitle", { name: machine.name });
      if (!machine.host?.desktop) throw new Error(m("desktopNone"));
      session = await api(`/api/spaces/${spaceId}/machines/${machineId}/desktop`, { method: "POST", body: {} });
      const { default: RFB } = await import("/machine/novnc/core/rfb.js");
      keysyms ??= (await import("/machine/novnc/core/input/keysymdef.js")).default;
      const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${session.socket}`;
      // The ticket travels as a subprotocol, not in the URL.
      channel = new DeskChannel(url, ["binary", session.token], (pcm) => speaker.play(pcm));
      rfb = new RFB($("#d-screen"), channel);
      // noVNC sizes its box with height:100%. WebKit (Safari, and every browser on iPhone) doesn't
      // resolve that against a parent sized by aspect-ratio, so the box was 0px high and the
      // picture scaled to nothing. Pin it to the parent's edges instead.
      Object.assign($("#d-screen").firstElementChild.style, { position: "absolute", inset: "0" });
      rfb.viewOnly = true;
      rfb.scaleViewport = true;
      rfb.background = "#111";
      rfb.addEventListener("connect", () => {
        state.textContent = m("desktopWatching");
        if (controlButton) controlButton.hidden = session.mode !== "control";
        if (soundOn) channel.control({ audio: true });
      });
      rfb.addEventListener("clipboard", (event) => {
        const text = event.detail.text ?? "";
        if (!text || text === lastClip) return;
        lastClip = text;
        clip.value = text;
        navigator.clipboard?.writeText(text).then(() => toast(m("desktopClipboardCopied")), () => {});
      });
      rfb.addEventListener("disconnect", () => {
        rfb = null;
        channel = null;
        controlling = false;
        if (clipSend) clipSend.disabled = true;
        if (kbdButton) kbdButton.disabled = true;
        if (controlButton) {
          controlButton.hidden = true;
          controlButton.textContent = m("desktopTakeOver");
        }
        state.textContent = m("desktopClosed");
        $("#d-again").hidden = false;
      });
    } catch (error) {
      state.textContent = m("desktopClosed");
      $("#d-again").hidden = false;
      toastError(error);
    }
  };

  controlButton?.addEventListener("click", async () => {
    if (!session) return;
    const on = !controlling;
    try {
      await api(`/api/spaces/${spaceId}/machines/${machineId}/desktop/${session.sid}/control`, { method: "POST", body: { on } });
      setControl(on);
    } catch (error) {
      toastError(error);
    }
  });
  soundButton.addEventListener("click", () => setSound(!soundOn));
  $("#d-clip-toggle").addEventListener("click", (event) => {
    const panel = $("#d-clip-panel");
    panel.hidden = !panel.hidden;
    event.currentTarget.setAttribute("aria-expanded", String(!panel.hidden));
  });
  clipSend?.addEventListener("click", () => {
    if (!controlling || !rfb) return;
    lastClip = clip.value;
    rfb.clipboardPasteFrom(clip.value);
    toast(m("desktopClipboardSent"));
    rfb.focus({ preventScroll: true });
  });
  $("#d-screen").addEventListener("pointerdown", () => offerClipboard());
  kbdButton?.addEventListener("click", () => {
    kbdReset();
    kbd.focus({ preventScroll: true });
  });
  kbd?.addEventListener("input", (event) => {
    if (!event.isComposing) kbdSync();
  });
  kbd?.addEventListener("compositionend", () => kbdSync());
  kbd?.addEventListener("keydown", (event) => {
    // Enter doesn't change an input's value: send it here.
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      if (rfb && controlling) rfb.sendKey(KEY.enter, "Enter");
    }
  });
  $("#d-full").addEventListener("click", () => $("#d-screen").requestFullscreen?.().catch(() => {}));
  $("#d-again").addEventListener("click", () => connect());
  // Leaving the page closes the session (and hands back the mouse and keyboard).
  window.addEventListener("pagehide", () => rfb?.disconnect());
  connect();
  return {};
}

export const views = { home: renderHome, desktop: renderDesktop };

/** Two live facts for the space's card on the spaces list. */
export async function cardFacts(spaceId) {
  const { machines } = await api(`/api/spaces/${spaceId}/machines`);
  return [
    { label: m("cardComputers"), value: String(machines.length) },
    { label: m("cardOnline"), value: String(machines.filter((x) => x.online).length) },
  ];
}

