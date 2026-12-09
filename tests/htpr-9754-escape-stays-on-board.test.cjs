const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const React = require("react");
const { createRoot } = require("react-dom/client");
const { JSDOM } = require("jsdom");
const { QueryClient } = require("@tanstack/react-query");
const { loadModule } = require("./helpers/loadModule.cjs");

const locator = loadModule("src/lib/auth/ticketDetailLocator.ts");
const { HTPR_9621_AUTO_SWITCH_ACCOUNT_FLAG } = loadModule("src/lib/flags/definitions/htpr-9621-auto-switch-account.ts");
const FIX_FLAG_KEY = "htpr-9754-escape-stays-on-board";

const ticket = "/detail/project-7049/6515";
const board = "/project?id=7049&view=default";
const userId = 985;

function returnToBoard(t, { fixOn }) {
  const dom = new JSDOM('<div id="root"></div>', { url: "https://app.hypertask.ai" + ticket });
  const names = ["window", "document", "IS_REACT_ACT_ENVIRONMENT"];
  const previous = Object.fromEntries(names.map((name) => [name, global[name]]));
  Object.assign(global, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  document.cookie = `nookies_user=${encodeURIComponent(JSON.stringify({ id: userId }))}; path=/`;
  const submits = [];
  dom.window.HTMLFormElement.prototype.submit = function submit() {
    submits.push({ action: this.getAttribute("action"), fields: [...this.querySelectorAll("input")].map((input) => [input.name, input.value]) });
  };
  const switcher = [];
  const client = new QueryClient();
  client.setQueryData(["feature-flags", userId], {
    [HTPR_9621_AUTO_SWITCH_ACCOUNT_FLAG]: true,
    [FIX_FLAG_KEY]: fixOn,
  });
  const store = { set: (_atom, value) => switcher.push(value) };
  const { TicketAccountSwitchProbe } = loadModule("src/lib/auth/ticketAccountSwitchProbe.tsx", {
    "next/navigation": { usePathname: () => ticket },
    "@tanstack/react-query": { QueryClientContext: React.createContext(client) },
    jotai: { useStore: () => store },
    "@/lib/auth/ticketDetailLocator": locator,
    "@/store": { showAccountSwitcherAtom: {} },
  });
  const renderer = createRoot(document.getElementById("root"));
  t.after(async () => {
    await React.act(async () => renderer.unmount());
    client.clear();
    dom.window.close();
    for (const name of names) global[name] = previous[name];
  });
  window.history.replaceState(null, "", board);
  const hiddenBoard = document.createElement("div");
  hiddenBoard.hidden = true;
  hiddenBoard.innerHTML = '<h1 id="unauthorized-title">Unavailable</h1>';
  document.body.append(hiddenBoard);
  return {
    submits,
    switcher,
    render: () => React.act(async () => {
      renderer.render(React.createElement(TicketAccountSwitchProbe));
      await new Promise((resolve) => setImmediate(resolve));
    }),
  };
}

test("flag on: Escape back to the board never posts the ticket account switch", async (t) => {
  const page = returnToBoard(t, { fixOn: true });
  await page.render();
  assert.deepEqual(page.submits, []);
  assert.deepEqual(page.switcher, []);
  assert.equal(window.location.pathname + window.location.search, board);
});

test("flag off: the stale ticket path still posts the switch that reopens the ticket", async (t) => {
  const page = returnToBoard(t, { fixOn: false });
  await page.render();
  assert.deepEqual(page.submits, [{
    action: "/api/auth/ticket-account-switch",
    fields: [["projectSlug", "project-7049"], ["uniqueIndex", "6515"]],
  }]);
});

test("flag on: the unavailable ticket page itself still posts the switch", async (t) => {
  const page = returnToBoard(t, { fixOn: true });
  window.history.replaceState(null, "", ticket + "/");
  await page.render();
  assert.equal(page.submits.length, 1);
  assert.deepEqual(page.submits[0].fields, [["projectSlug", "project-7049"], ["uniqueIndex", "6515"]]);
});

test("flag on: the choose-account cookie opens the switcher only on the ticket page", async (t) => {
  const page = returnToBoard(t, { fixOn: true });
  document.cookie = "ticket-account-switch=choose; path=/";
  await page.render();
  assert.deepEqual(page.switcher, []);
  window.history.replaceState(null, "", ticket);
  locator.submitTicketAccountSwitch(ticket, () => page.switcher.push(true), true);
  assert.deepEqual(page.switcher, [true]);
});

test("the fix ships as an Everyone bugfix flag", () => {
  const flagPath = path.join(process.cwd(), "src/lib/flags/definitions/htpr-9754-escape-stays-on-board.ts");
  assert.equal(fs.existsSync(flagPath), true, "expected bugfix flag definition file to exist");
  const fixFlag = loadModule("src/lib/flags/definitions/htpr-9754-escape-stays-on-board.ts");
  assert.equal(fixFlag.default.key, FIX_FLAG_KEY);
  assert.equal(fixFlag.default.kind, "bugfix");
  assert.equal(fixFlag.default.defaultMode, "EVERYONE");
  assert.equal(fixFlag.default.releaseRisk.risk, "small");
});
