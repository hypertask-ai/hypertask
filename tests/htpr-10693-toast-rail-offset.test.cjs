const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const React = require("react");
const { createRoot } = require("react-dom/client");
const { JSDOM } = require("jsdom");
const hotToast = require("react-hot-toast");
const { loadModule, loadSource } = require("./helpers/loadModule.cjs");

const railConstants = loadModule("src/lib/constants/appShellRail.ts");
const provider = fs.readFileSync(
  path.resolve(__dirname, "../src/components/ProviderGlobal/GloablProviders.tsx"),
  "utf8",
);
const toasterMarkup = provider.slice(
  provider.indexOf("      <Toaster"),
  provider.indexOf("      <SingleUndoToaster"),
);
const railOnDeclaration = provider.match(/const appShellRailOn = .+;/)[0];
const { StandardToaster } = loadSource(`import { Toaster } from "react-hot-toast";
import { APP_SHELL_RAIL_OFFSET } from "@/lib/constants/appShellRail";
export function StandardToaster({ mbl, railEnabled }) {
  const appShellRailAtom = railEnabled;
  const useRecoilValue = (value) => value;
  ${railOnDeclaration}
  return <>${toasterMarkup}</>;
}`, {
  "react-hot-toast": hotToast,
  "@/lib/constants/appShellRail": railConstants,
}, { tsx: true });

async function renderContainer(t, props) {
  const dom = new JSDOM("<!doctype html><div id='root'></div>", { url: "https://example.test" });
  const previous = {};
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    MutationObserver: dom.window.MutationObserver,
    matchMedia: () => ({ matches: false }),
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    previous[key] = global[key];
    global[key] = value;
  }
  const root = createRoot(document.getElementById("root"));
  t.after(async () => {
    await React.act(async () => {
      hotToast.toast.removeAll();
      root.unmount();
    });
    dom.window.close();
    Object.assign(global, previous);
  });
  await React.act(async () => root.render(React.createElement(StandardToaster, props)));
  await React.act(async () => {
    hotToast.toast("Switched to person@example.test", { duration: Infinity });
  });
  assert.match(document.body.textContent, /Switched to person@example\.test/);
  return document.querySelector("[data-rht-toaster]");
}

test("desktop toasts start 8px past the current rail width", async (t) => {
  const container = await renderContainer(t, { mbl: false, railEnabled: true });
  assert.equal(container.style.left, "calc(var(--app-shell-rail-w, 48px) + 8px)");
  assert.equal(container.style.bottom, "16px");
});

for (const [layout, props] of [
  ["desktop without the rail", { mbl: false, railEnabled: false }],
  ["mobile", { mbl: true, railEnabled: true }],
]) {
  test(`${layout} keeps the default toast inset`, async (t) => {
    const container = await renderContainer(t, props);
    assert.equal(container.style.left, "16px");
    assert.equal(container.style.right, "16px");
  });
}
