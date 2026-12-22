"""Generates docs/images/machine-architecture.svg and docs/images/machine-desktop-relay.svg
in the style of docs/images/architecture.svg (same palette, fonts and box shapes).
Run from the repository root: python3 scripts/machine-diagrams.py"""
import sys
from html import escape

OUT = sys.argv[1] if len(sys.argv) > 1 else "docs/images"
FONT = "system-ui, -apple-system, Segoe UI, Helvetica, Arial, sans-serif"
BLUE, BLUE_BG = "#1971c2", "#eef6ff"
PURPLE, PURPLE_BG = "#9c36b5", "#f8f0fc"
GREEN, GREEN_BG = "#2f9e44", "#ebfbee"
ORANGE, ORANGE_BG = "#e8590c", "#fff4e6"
GREY_BG, GREY = "#f1f3f5", "#adb5bd"
INK, INK2 = "#212529", "#495057"


class Svg:
    def __init__(self, w, h, label):
        self.w, self.h, self.label = w, h, label
        self.back, self.parts, self.front = [], [], []
        self.boxes = {}

    def group(self, x, y, w, h, title, color, bg, dashed=False):
        dash = ' stroke-dasharray="10 7"' if dashed else ""
        self.back.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="18" fill="{bg}" stroke="{color}" stroke-width="2.5"{dash}/>')
        self.front.append(f'<text x="{x + 24}" y="{y + 30}" font-size="17" font-weight="700" fill="{color}" stroke="{bg}" stroke-width="6" paint-order="stroke">{escape(title)}</text>')

    def box(self, key, x, y, w, h, title, lines=(), style="plain", top=False):
        fill, stroke, dash = GREY_BG, GREY, ""
        if style == "new":
            fill, stroke, dash = ORANGE_BG, ORANGE, ' stroke-dasharray="8 5"'
        elif style == "store":
            fill, stroke = "#fff9db", "#f08c00"
        elif style == "do":
            fill, stroke = "#e7f5ff", BLUE
        elif style == "container":
            fill, stroke = GREEN_BG, GREEN
        self.parts.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="10" fill="{fill}" stroke="{stroke}" stroke-width="2"{dash}/>')
        cx = x + w / 2
        n = len(lines)
        top = y + 30 if top else y + h / 2 - (n * 18) / 2 + 2
        self.parts.append(f'<text x="{cx}" y="{top}" font-size="17" font-weight="600" text-anchor="middle" fill="{INK}">{escape(title)}</text>')
        for i, line in enumerate(lines):
            self.parts.append(f'<text x="{cx}" y="{top + 21 + i * 18}" font-size="13" text-anchor="middle" fill="{INK2}">{escape(line)}</text>')
        self.boxes[key] = (x, y, w, h)

    def chip(self, x, y, w, text, color=BLUE, dashed=False):
        dash = ' stroke-dasharray="6 4"' if dashed else ""
        self.front.append(f'<rect x="{x}" y="{y}" width="{w}" height="26" rx="13" fill="#fff" stroke="{color}" stroke-width="1.6"{dash}/>')
        self.front.append(f'<text x="{x + w / 2}" y="{y + 17.5}" font-size="12.5" text-anchor="middle" fill="{color}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">{escape(text)}</text>')

    def anchor(self, key, side, frac=0.5):
        x, y, w, h = self.boxes[key]
        return {
            "top": (x + w * frac, y), "bottom": (x + w * frac, y + h),
            "left": (x, y + h * frac), "right": (x + w, y + h * frac),
        }[side]

    def arrow(self, a, b, label=None, color="#868e96", dashed=False, both=False, lx=0, ly=0, path=None):
        dash = ' stroke-dasharray="7 5"' if dashed else ""
        mid = "url(#a-%s)" % color.strip("#")
        start = f' marker-start="url(#s-{color.strip("#")})"' if both else ""
        pts = [a] + (path or []) + [b]
        d = "M" + " L".join(f"{px:.1f},{py:.1f}" for px, py in pts)
        self.parts.append(f'<path d="{d}" fill="none" stroke="{color}" stroke-width="2"{dash} marker-end="{mid}"{start}/>')
        if label:
            # label at the middle of the longest segment
            segs = list(zip(pts, pts[1:]))
            (x1, y1), (x2, y2) = max(segs, key=lambda s: abs(s[0][0] - s[1][0]) + abs(s[0][1] - s[1][1]))
            mx, my = (x1 + x2) / 2 + lx, (y1 + y2) / 2 + ly
            for i, line in enumerate(label.split("\n")):
                t = escape(line)
                self.front.append(f'<text x="{mx}" y="{my + i * 15}" font-size="12.5" text-anchor="middle" fill="{color if color != "#868e96" else INK2}" stroke="#fff" stroke-width="4" paint-order="stroke">{t}</text>')

    def note(self, x, y, text, size=13, color=INK2, anchor="start", weight="400"):
        for i, line in enumerate(text.split("\n")):
            self.front.append(f'<text x="{x}" y="{y + i * (size + 5)}" font-size="{size}" font-weight="{weight}" text-anchor="{anchor}" fill="{color}">{escape(line)}</text>')

    def render(self):
        colors = {"868e96", BLUE.strip("#"), ORANGE.strip("#"), PURPLE.strip("#"), GREEN.strip("#")}
        defs = "".join(
            f'<marker id="a-{c}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#{c}"/></marker>'
            f'<marker id="s-{c}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#{c}"/></marker>'
            for c in colors
        )
        body = "".join(self.back + self.parts + self.front)
        return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {self.w} {self.h}" font-family="{FONT}" role="img" aria-label="{escape(self.label)}">'
                f'<defs>{defs}</defs><rect width="{self.w}" height="{self.h}" fill="#fff"/>{body}</svg>')


def architecture():
    s = Svg(1540, 1240, "Machine Space components: the Worker and MachineDO on Cloudflare, msc and its backends on the computer, and the planned remote desktop")
    W = 260
    # actors
    s.box("browser", 40, 30, W, 70, "Browser", ["space page (machine.js)"])
    s.box("agents", 360, 30, W, 70, "Agents", ["Claude, ChatGPT, … over MCP"])
    s.box("viewer", 680, 30, W, 70, "Desktop viewer", ["noVNC page (phase 1)"], style="new")
    s.box("person", 1240, 30, W, 70, "Person at the computer", ["msc CLI / terminal UI"])

    s.group(20, 150, 1500, 470, "Cloudflare: machine.littlelittlecloud.com (one Worker, wrangler.machine.jsonc)", BLUE, BLUE_BG)
    s.box("api", 40, 200, W, 92, "Web + /api", ["session; owner/admin manage", "list · add · pair · claim · remove"])
    s.box("mcp", 360, 200, W, 92, "OAuth + /mcp", ["status · exec · exec_output · exec_kill", "power · diagnose · computer · browser"])
    s.box("deskroutes", 680, 200, W, 92, "Desktop routes", ["create session (owner/admin)", "viewer WS · connector WS"], style="new")
    s.box("conn", 1000, 200, W, 92, "Connector routes", ["pair · requests/poll · check", "/machines/:id/connect (secret)"])
    s.box("r2", 1300, 200, 200, 92, "R2 (MSC)", ["msc binaries", "latest.json"], style="store")

    s.box("type", 200, 340, 420, 80, "Space type \"machine\" (src/spaces/machine)", ["resolveMachine · roles · callMachine · machine_calls meter"])
    s.box("d1", 40, 480, 300, 100, "D1", ["machine (secret hash, host_info,", "settings, last_seen) · machine_request", "activity · usage_meter"], style="store")
    s.box("do", 540, 460, 520, 130, "MachineDO (one per machine)", ["idFromName(machineId) · Hibernation API WebSocket", "call(): request → response, timeout · alarm: 3 min heartbeat", "hello → host_info · job_finished → activity + push", "phase 1: also relays desktop streams (option A)"], style="do")
    s.box("push", 1240, 480, 260, 100, "Queue + Web Push", ["job finished → the other", "members are notified"], style="store")

    s.group(20, 680, 1500, 540, "The computer: msc (C#, msc/), one service per computer, dials out, no inbound port", PURPLE, PURPLE_BG)
    s.box("connection", 40, 730, 250, 92, "Connection", ["one WebSocket to MachineDO", "30 s ping · hello · dispatch"])
    s.box("jobs", 320, 730, 280, 92, "Jobs", ["~/.agent-space/jobs/<id>", "msc jobrun · ≤ 4 running"])
    s.box("settings", 630, 730, 210, 92, "Settings + Shares", ["msc set network|gpu", "msc share"])
    s.box("caps", 870, 730, 330, 92, "Capabilities + Grants", ["~/.agent-space/local.json", "computer · browser · shell (msc allow)"])
    s.box("svc", 1230, 730, 270, 92, "Service + Pairing", ["launchd / systemd / Startup", "pair · update · doctor"])

    s.group(40, 900, 640, 300, "Docker backend (default): one hardened container per machine", GREEN, GREEN_BG)
    s.box("work", 60, 950, 600, 92, "Work container (agentspace-work)", ["--read-only · --cap-drop ALL · no-new-privileges · non-root", "/workspace · /shares/<name> · /jobs · bash, git, Python, Node"], style="container")
    s.box("desk", 60, 1062, 600, 122, "Desktop (phase 1, desktop image, +190 MB)", ["Xvfb :1 · jwm · xterm · x11vnc on 127.0.0.1:5900", "mouse/keys: docker exec xdotool · screenshot: shot.py (Pillow)", "VNC: docker exec -i … socat (no published port)"], style="new")

    s.box("host", 720, 950, 250, 92, "Host backend", ["msc allow shell", "commands on the computer"])
    s.box("cua", 1000, 950, 240, 92, "cua computer-server", ["host computer use", "127.0.0.1, random port"])
    s.box("ego", 1260, 950, 240, 92, "ego lite", ["host browser use", "the owner's own browser"])
    s.note(735, 1090, "On the host, computer and browser use need a grant that only the\nperson at the computer gives (msc allow computer|browser [--for N]).\nThe space never turns anything on: settings, shares and grants are\nchosen at the computer and reported to the space in hello.", 13.5)

    # arrows: actors → Worker
    s.arrow(s.anchor("browser", "bottom"), s.anchor("api", "top"), "HTTPS + session", lx=58, ly=-28)
    s.arrow(s.anchor("agents", "bottom"), s.anchor("mcp", "top"), "OAuth (as the user)", lx=66, ly=-28)
    s.arrow(s.anchor("viewer", "bottom"), s.anchor("deskroutes", "top"), "WebSocket", color=ORANGE, dashed=True, lx=40, ly=-28)
    s.arrow(s.anchor("api", "bottom", 0.7), s.anchor("type", "top", 0.1), "tools endpoint", lx=-62, ly=0)
    s.arrow(s.anchor("mcp", "bottom"), s.anchor("type", "top", 0.6))
    s.arrow(s.anchor("type", "bottom", 0.15), s.anchor("d1", "top", 0.6))
    s.arrow(s.anchor("type", "bottom", 0.85), s.anchor("do", "top", 0.15), "RPC call(method)", lx=70)
    s.arrow(s.anchor("deskroutes", "bottom"), s.anchor("do", "top", 0.55), color=ORANGE, dashed=True)
    s.arrow(s.anchor("conn", "bottom", 0.3), s.anchor("do", "top", 0.88), "WS upgrade", lx=40)
    s.arrow(s.anchor("conn", "right"), s.anchor("r2", "left"))
    s.arrow(s.anchor("do", "left", 0.65), s.anchor("d1", "right", 0.6), "host_info,\nlast_seen", ly=-8)
    s.arrow(s.anchor("do", "right", 0.6), s.anchor("push", "left", 0.58), "notify", ly=-6)
    # Cloudflare ⇄ computer (in the gap between the two groups)
    s.arrow(s.anchor("connection", "top", 0.4), s.anchor("do", "bottom", 0.2), "control WebSocket, JSON frames (msc dials out)", both=True, color=BLUE,
            path=[(140, 642), (644, 642)], lx=0, ly=-6)
    s.arrow(s.anchor("connection", "top", 0.8), s.anchor("do", "bottom", 0.62), "phase 1: desktop stream WebSocket (binary RFB)", color=ORANGE, dashed=True, both=True,
            path=[(240, 664), (862, 664)], lx=150, ly=-6)
    s.arrow(s.anchor("person", "right", 0.5), s.anchor("svc", "right", 0.5), path=[(1528, 65), (1528, 776)])
    s.note(1516, 340, "msc allow\nmsc set\nmsc share", 12.5, INK2, "end")
    # msc internals
    s.arrow(s.anchor("connection", "right"), s.anchor("jobs", "left"), "exec", ly=-6)
    s.arrow(s.anchor("connection", "bottom", 0.5), s.anchor("caps", "bottom", 0.5), "computer · browser", path=[(165, 852), (1035, 852)], lx=180, ly=-6)
    s.arrow(s.anchor("jobs", "bottom", 0.3), s.anchor("work", "top", 0.57), path=[(404, 880)])
    s.note(414, 872, "docker exec msc jobrun", 12.5)
    s.arrow(s.anchor("jobs", "bottom", 0.85), s.anchor("host", "top", 0.4), "msc allow shell", path=[(558, 878), (820, 878)], lx=-40, ly=16)
    s.arrow(s.anchor("caps", "bottom", 0.75), s.anchor("cua", "top", 0.5))
    s.arrow(s.anchor("caps", "bottom", 0.95), s.anchor("ego", "top", 0.5), path=[(1183.5, 900), (1380, 900)])
    s.arrow(s.anchor("caps", "bottom", 0.1), s.anchor("desk", "right", 0.5), color=ORANGE, dashed=True,
            path=[(903, 866), (700, 866), (700, 1123)])
    s.note(912, 890, "xdotool · shot.py · socat", 12.5, ORANGE)
    return s.render()


def relay():
    s = Svg(1540, 900, "Remote desktop relay: option A reuses MachineDO, option B adds a DesktopSessionDO per session")
    for ox, title, color, bg in ((20, "A. Reuse MachineDO: three kinds of tagged sockets in one object", BLUE, BLUE_BG),
                                  (790, "B. New DesktopSessionDO: one object per viewing session", PURPLE, PURPLE_BG)):
        s.group(ox, 20, 730, 860, title, color, bg)

    # --- A
    s.box("a-view", 60, 80, 280, 70, "Browser (noVNC)", ["owner or admin"], style="new")
    s.box("a-worker", 60, 210, 650, 80, "Worker", ["POST …/desktop: role + host_info.desktop → sid, one-time token", "GET /desktop/:sid/view (token) · GET /machines/:id/desktop/:sid (secret)"])
    s.box("a-do", 60, 350, 650, 190, "MachineDO (existing)", [], style="do", top=True)
    s.chip(76, 400, 150, 'tag "control"')
    s.chip(238, 400, 226, 'tags "desk:<sid>", "msc"', ORANGE, True)
    s.chip(474, 400, 226, 'tags "desk:<sid>", "view"', ORANGE, True)
    s.note(385, 465, "webSocketMessage: a desk socket → forward the bytes to its peer\nsocket(): getWebSockets(\"control\")[0] · fetch() replaces only \"control\"\nalarm(): heartbeat + session limits · desktop_open sent from inside", 12.5, INK2, "middle")
    s.box("a-msc", 60, 610, 650, 90, "msc", ["control WebSocket (as today)  +  one desktop WebSocket per session", "VNC handshake done here (viewer never sees a password)"])
    s.box("a-ctr", 60, 770, 650, 80, "Work container (desktop image)", ["docker exec -i … socat - TCP:127.0.0.1:5900 → x11vnc"], style="container")
    s.arrow(s.anchor("a-view", "bottom"), s.anchor("a-worker", "top", 0.31), "wss + token", color=ORANGE, dashed=True, lx=45)
    s.arrow(s.anchor("a-worker", "bottom", 0.31), s.anchor("a-do", "top", 0.31), "stub.fetch(upgrade)", lx=72)
    s.arrow(s.anchor("a-worker", "bottom", 0.8), s.anchor("a-do", "top", 0.8), "upgrade", lx=36)
    s.arrow(s.anchor("a-msc", "top", 0.2), s.anchor("a-do", "bottom", 0.2), "control (JSON)", color=BLUE, both=True, lx=56)
    s.arrow(s.anchor("a-msc", "top", 0.55), s.anchor("a-do", "bottom", 0.55), "desktop (binary RFB)", color=ORANGE, dashed=True, both=True, lx=72)
    s.arrow(s.anchor("a-msc", "bottom"), s.anchor("a-ctr", "top"), "stdio", color=ORANGE, dashed=True, both=True, lx=28)

    # --- B
    s.box("b-view", 830, 80, 280, 70, "Browser (noVNC)", ["owner or admin"], style="new")
    s.box("b-worker", 830, 210, 650, 80, "Worker", ["POST …/desktop: role check → sid; MachineDO.call(\"desktop_open\")", "GET /desktop/:sid/view · GET /machines/:id/desktop/:sid"])
    s.box("b-mdo", 830, 350, 300, 190, "MachineDO (unchanged)", ["control WebSocket only", "forwards desktop_open", "like any other method"], style="do")
    s.box("b-ddo", 1170, 350, 310, 190, "DesktopSessionDO (new)", ["idFromName(sid) · new class: binding", "+ migration in every env", "pairs the 2 sockets · session limits"], style="new", top=True)
    s.chip(1200, 495, 115, 'tag "view"', ORANGE, True)
    s.chip(1335, 495, 115, 'tag "msc"', ORANGE, True)
    s.box("b-msc", 830, 610, 650, 90, "msc", ["control WebSocket (as today)  +  one desktop WebSocket per session", "VNC handshake done here (viewer never sees a password)"])
    s.box("b-ctr", 830, 770, 650, 80, "Work container (desktop image)", ["docker exec -i … socat - TCP:127.0.0.1:5900 → x11vnc"], style="container")
    s.arrow(s.anchor("b-view", "bottom"), s.anchor("b-worker", "top", 0.31), "wss + token", color=ORANGE, dashed=True, lx=45)
    s.arrow(s.anchor("b-worker", "bottom", 0.23), s.anchor("b-mdo", "top", 0.5), "RPC desktop_open", lx=-2, ly=-2)
    s.arrow(s.anchor("b-worker", "bottom", 0.8), s.anchor("b-ddo", "top", 0.5), "upgrade (both sides)", lx=0, ly=-2)
    s.arrow(s.anchor("b-msc", "top", 0.23), s.anchor("b-mdo", "bottom", 0.5), "control (JSON)", color=BLUE, both=True, lx=56)
    s.arrow(s.anchor("b-msc", "top", 0.8), s.anchor("b-ddo", "bottom", 0.5), "desktop (binary RFB)", color=ORANGE, dashed=True, both=True, lx=72)
    s.arrow(s.anchor("b-msc", "bottom"), s.anchor("b-ctr", "top"), "stdio", color=ORANGE, dashed=True, both=True, lx=28)
    return s.render()


open(f"{OUT}/machine-architecture.svg", "w").write(architecture())
open(f"{OUT}/machine-desktop-relay.svg", "w").write(relay())
print("ok")
