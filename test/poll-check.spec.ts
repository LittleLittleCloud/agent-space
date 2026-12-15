import { describe, expect, it } from "vitest";

import { findPolling, pollingWarning } from "../src/spaces/app/poll-check";

const page = (script: string) => `<!doctype html><main id="root"></main><script>${script}</script>`;

describe("finding pages that poll", () => {
  it("finds a timer that calls the app, directly or through the page's own functions", () => {
    expect(findPolling(page(`setInterval(() => app.call("list"), 5000);`))).toEqual([`setInterval(() => app.call("list"), 5000);`]);
    expect(findPolling(page(`setInterval(async function () { render(await app.state({ prefix: "x:" })); }, 3000);`))).toHaveLength(1);
    expect(
      findPolling(
        page(`
          function load() { return app.call("get_game", { gameId: id }); }
          function refresh() { load().then(render); }
          setInterval(refresh, 5000);
        `),
      ),
    ).toEqual(["setInterval(refresh, 5000);"]);
    expect(findPolling(page(`const tick = () => { refresh(); }; const refresh = async () => render(await app.state({ keys: ["a"] })); window.setInterval(tick, 2000);`))).toHaveLength(1);
  });

  it("finds a timeout that starts its own function again", () => {
    expect(findPolling(page(`async function poll() { render(await app.call("get")); setTimeout(poll, 5000); } poll();`))).toEqual([
      `async function poll() { render(await app.call("get")); setTimeout(poll, 5000); } poll();`,
    ]);
    expect(findPolling(page(`function poll() { app.call("get").then(function (g) { render(g); setTimeout(poll, 4000); }); }`))).toHaveLength(1);
    expect(findPolling(page(`function loop() { setTimeout(() => { refresh(); loop(); }, 5000); } function refresh() { app.state({ keys: ["a"] }).then(render); }`))).toHaveLength(1);
  });

  it("leaves alone pages that only use timers for other things", () => {
    // Patterns from a real board-game page: a replay that only redraws, a debounced search, a copied-link label, and handlers that call the app on a click.
    const html = page(`
      (function () {
        var playTimer = null, searchTimer = null, replayStep = 0;
        function renderInvite(g) {
          var join = document.createElement("button");
          join.addEventListener("click", function () { app.call("join_game", { gameId: g.id }).then(renderBoard); });
        }
        function renderBoard() {
          document.getElementById("board").innerHTML = "";
          var piece = document.createElement("button");
          piece.addEventListener("click", function () { app.call("legal_moves", { from: "1,7" }).then(renderBoard); });
          renderInvite(currentGame);
        }
        function startPlay() {
          playTimer = setInterval(function () { replayStep++; renderBoard(); }, 800);
        }
        function loadList() { return app.call("list_games", {}).then(renderList); }
        searchEl.addEventListener("input", function () {
          clearTimeout(searchTimer);
          searchTimer = setTimeout(function () { loadList(); }, 300);
        });
        function copied(btn) { setTimeout(function () { btn.textContent = "Copy link"; }, 2500); }
        // setInterval(loadList, 5000) was here once
        var note = "setInterval(() => app.call('x'), 1000)";
        app.onChange(function () { loadList(); });
        loadList();
      })();
    `);
    expect(findPolling(html)).toEqual([]);
    expect(pollingWarning(html)).toBeNull();
  });

  it("only reads inline scripts", () => {
    expect(findPolling(`<script src="x.js"></script><p>setInterval(() => app.call("x"), 1)</p>`)).toEqual([]);
  });

  it("tells the agent to use app.onChange", () => {
    const warning = pollingWarning(page(`setInterval(refresh, 5000); function refresh() { app.call("list"); }`));
    expect(warning).toContain("`setInterval(refresh, 5000);");
    expect(warning).toContain("app.onChange");
  });
});
