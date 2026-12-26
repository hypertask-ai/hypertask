const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const React = require("react");
const { createRoot } = require("react-dom/client");
const { JSDOM } = require("jsdom");
const hotToast = require("react-hot-toast");
const { loadModule, loadSource } = require("./helpers/loadModule.cjs");

const rootDir = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(rootDir, file), "utf8");
const mobileContext = React.createContext(false);
const mobileTarget = read("src/lib/configs/general.config.ts").match(/export const MOBILE_TARGET =\s*"([^"]+)"/)[1];
const undo = loadModule("src/components/undoToast/index.tsx", {
  "@/lib/contexts/mobileContext": { MobileViewContext: mobileContext },
  "@/lib/configs/general.config": { MOBILE_TARGET: mobileTarget },
  "@/lib/toastIdsToDismiss": { toastIdsToDismiss: () => ({ toasts: [], undoToasts: [] }) },
  "@/lib/constants/appShellRail": { APP_SHELL_RAIL_OFFSET: "calc(var(--app-shell-rail-w, 48px) + 8px)" },
});
const { shouldResume, useMobileToastAutoDismiss } = loadModule("src/components/undoToast/useMobileToastAutoDismiss.ts");
const globalSource = read("src/components/ProviderGlobal/GloablProviders.tsx");
const toasterMarkup = globalSource.slice(globalSource.indexOf("      <Toaster"), globalSource.indexOf("      {showGlobalCreateHTCTask.show && ("));
const { Toasts } = loadSource(`import { Toaster } from "react-hot-toast";
import { SingleUndoToaster } from "@/components/undoToast";
import { APP_SHELL_RAIL_OFFSET } from "@/lib/constants/appShellRail";
export function Toasts({mbl, appShellRailOn}) { return <>${toasterMarkup}</>; }`, {
  "react-hot-toast": hotToast,
  "@/components/undoToast": undo,
  "@/lib/constants/appShellRail": { APP_SHELL_RAIL_OFFSET: "calc(var(--app-shell-rail-w, 48px) + 8px)" },
}, { tsx: true });

async function fixture(t, { mobile = false, rail = true } = {}) {
  const dom = new JSDOM("<!doctype html><div id='root'></div>", { url: "https://example.test" });
  const previous = {};
  for (const [key, value] of Object.entries({
    window: dom.window, document: dom.window.document, MutationObserver: dom.window.MutationObserver,
    matchMedia: () => ({ matches: false }), IS_REACT_ACT_ENVIRONMENT: true,
  })) { previous[key] = global[key]; global[key] = value; }
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  hotToast.toast.removeAll();
  hotToast.toast.removeAll(undo.SINGLE_UNDO_TOASTER_ID);
  const root = createRoot(document.getElementById("root"));
  let namedStore;
  let defaultStore;
  function App() {
    namedStore = hotToast.useToasterStore({}, undo.SINGLE_UNDO_TOASTER_ID);
    defaultStore = hotToast.useToasterStore();
    useMobileToastAutoDismiss();
    useMobileToastAutoDismiss(undo.SINGLE_UNDO_TOASTER_ID);
    return React.createElement(mobileContext.Provider, { value: mobile },
      React.createElement(Toasts, { mbl: mobile, appShellRailOn: rail && !mobile }));
  }
  await React.act(async () => root.render(React.createElement(App)));
  t.after(async () => {
    await React.act(async () => {
      hotToast.toast.removeAll(); hotToast.toast.removeAll(undo.SINGLE_UNDO_TOASTER_ID); root.unmount();
    });
    t.mock.timers.reset();
    dom.window.close();
    Object.assign(global, previous);
  });
  return {
    async show(message, data = message, handler = async () => {}) {
      let id;
      await React.act(async () => { id = undo.UndoToaster(message, data, handler, mobile); });
      return id;
    },
    async tick(ms) { await React.act(async () => t.mock.timers.tick(ms)); },
    async event(target, type) { await React.act(async () => target.dispatchEvent(new dom.window.MouseEvent(type, { bubbles: true }))); },
    card() { return document.querySelector(`[data-rht-toaster="${undo.SINGLE_UNDO_TOASTER_ID}"] > div > div`); },
    namedToasts() { return namedStore.toasts; },
    defaultToasts() { return defaultStore.toasts; },
  };
}

for (const mobile of [false, true]) {
  test(`single toast replaces only the undo card with unique action IDs (${mobile ? "phone" : "desktop"})`, async (t) => {
    const f = await fixture(t, { mobile });
    await React.act(async () => hotToast.toast.success("Other notification", { duration: Infinity }));
    const first = await f.show("First action");
    assert.deepEqual(f.namedToasts().map((toast) => toast.id), [first]);
    await React.act(async () => hotToast.toast.success("Default toaster twin", { id: first, toasterId: "default", duration: Infinity }));
    const undone = [];
    const second = await f.show("Marked as Done.", { id: 2 }, async (data, id) => undone.push([data, id]));
    assert.notEqual(first, second);
    assert.deepEqual(f.namedToasts().map((toast) => toast.id), [second]);
    assert.equal(f.defaultToasts().find((toast) => toast.id === first).visible, true);
    assert.equal(document.body.textContent.includes("First action"), false);
    assert.equal(document.querySelectorAll('[aria-label="Undo"]').length, 1);
    assert.ok(document.body.textContent.includes("Other notification"));
    const card = f.card();
    assert.equal(card.style.opacity, "1");
    assert.equal(card.style.transition, "opacity 200ms ease-in-out");
    const tokens = mobile
      ? ["bg-modalBackground", "text-white-black", "rounded-[5px]", "gap-1", "max-w-[110px]", "flex-col"]
      : ["bg-modalBackground", "text-white-black", "font-normal", "border-l-[3px]", "border-hypertasks-header-blue", "rounded-[5px]", "min-h-10", "gap-2"];
    for (const token of tokens) assert.ok(card.classList.contains(token));
    const undoButton = card.querySelector('[aria-label="Undo"]');
    assert.equal(undoButton.textContent, "Undo");
    if (!mobile) assert.ok(undoButton.classList.contains("font-normal"));
    assert.ok(undoButton.classList.contains("text-text-light-gray"));
    assert.ok(undoButton.classList.contains("hover:text-white-black"));
    assert.equal(card.querySelector("svg").getAttribute("width"), "14");
    if (mobile) for (const button of card.querySelectorAll("button")) assert.ok(button.classList.contains("min-h-[44px]"));
    const container = card.parentElement.parentElement;
    assert.equal(container.style.left, mobile ? "16px" : "calc(var(--app-shell-rail-w, 48px) + 8px)");
    assert.equal(card.parentElement.style[mobile ? "top" : "bottom"], "0px");
    if (mobile) {
      assert.equal(container.style.top, "52%");
      assert.equal(container.style.bottom, "16px");
    }
    await f.event(undoButton, "click");
    assert.deepEqual(undone, [[{ id: 2 }, second]]);
    await React.act(async () => hotToast.toast.success("Second default twin", { id: second, toasterId: "default", duration: Infinity }));
    await f.event(card.querySelector('[aria-label="Dismiss"]'), "click");
    assert.equal(f.namedToasts().find((toast) => toast.id === second).visible, false);
    assert.equal(f.defaultToasts().find((toast) => toast.id === second).visible, true);
    assert.equal(f.card().style.opacity, "0");
    await f.tick(200);
    assert.deepEqual(f.namedToasts(), []);
    assert.equal(f.defaultToasts().find((toast) => toast.id === second).visible, true);
    assert.equal(f.card(), null);
  });

  test(`Undo handler's unscoped dismissal reaches the real named store (${mobile ? "phone" : "desktop"})`, async (t) => {
    const f = await fixture(t, { mobile });
    const undone = [];
    const id = await f.show("Undo action", { id: 3 }, async (data, toastId) => {
      undone.push([data, toastId]);
      hotToast.toast.dismiss(toastId);
    });
    await f.event(f.card().querySelector('[aria-label="Undo"]'), "click");
    assert.deepEqual(undone, [[{ id: 3 }, id]]);
    assert.equal(f.namedToasts().find((toast) => toast.id === id).visible, false);
    assert.equal(f.card().style.opacity, "0");
    await f.tick(200);
    assert.deepEqual(f.namedToasts(), []);
    assert.equal(f.card(), null);
  });

  test(`single toast expires after 5000ms then removes after 200ms (${mobile ? "phone" : "desktop"})`, async (t) => {
    const f = await fixture(t, { mobile });
    await f.show("Timed action");
    await f.tick(4999);
    assert.equal(f.card().style.opacity, "1");
    await f.tick(1);
    assert.equal(f.card().style.opacity, "0");
    await f.tick(199);
    assert.ok(f.card());
    await f.tick(1);
    assert.equal(f.card(), null);
  });
}

test("hover pauses only undo duration and mouseleave resumes it", async (t) => {
  const f = await fixture(t);
  await f.show("Hovered action");
  await React.act(async () => hotToast.toast.success("Unrelated timed notification"));
  await f.tick(1000);
  await f.event(f.card(), "mouseover");
  await f.tick(6000);
  assert.equal(f.card().style.opacity, "1");
  await f.tick(1000);
  assert.equal(document.body.textContent.includes("Unrelated timed notification"), false);
  await f.event(f.card(), "mouseout");
  await f.tick(3999);
  assert.equal(f.card().style.opacity, "1");
  await f.tick(1);
  assert.equal(f.card().style.opacity, "0");
});

for (const type of ["touchend", "touchcancel"]) {
  test(`phone ${type} resumes a synthetic-hover pause without inflating idle timers`, async (t) => {
    const f = await fixture(t, { mobile: true });
    await f.show("Phone action");
    await f.event(document, type);
    await f.tick(1000);
    await f.event(f.card(), "mouseover");
    await f.tick(1000);
    await f.event(document, type);
    await f.tick(4000);
    assert.equal(f.card().style.opacity, "0");
  });
}


test("the global provider always mounts the named undo toaster and mobile auto-dismiss hook", () => {
  assert.match(globalSource, /useMobileToastAutoDismiss\(SINGLE_UNDO_TOASTER_ID\)/);
  assert.match(toasterMarkup, /<SingleUndoToaster mobile=\{mbl\} appShellRailOn=\{appShellRailOn\} \/>/);
});

const endPause = (store, item, now) => {
  item.pauseDuration += now - (store.pausedAt || 0);
  return { pausedAt: undefined };
};
const scheduledDismissAt = (store, item, now) => {
  if (store.pausedAt !== undefined) return null;
  return now + Math.max(item.duration + item.pauseDuration - (now - item.createdAt), 0);
};

test("a paused toast schedules no dismiss timer", () => {
  const item = { createdAt: 0, duration: 3000, pauseDuration: 0 };
  assert.strictEqual(
    scheduledDismissAt({ pausedAt: 500 }, item, 4000),
    null,
    "bug repro: a paused toast schedules no dismiss timer (forever toast)",
  );
});

test("a paused toast resumes and dismisses after its pause", () => {
  const item = { createdAt: 0, duration: 3000, pauseDuration: 0 };
  let store = { pausedAt: 500 };
  if (shouldResume(store.pausedAt)) store = endPause(store, item, 700);
  assert.strictEqual(item.pauseDuration, 200, "paused 500->700 adds 200ms");
  assert.strictEqual(scheduledDismissAt(store, item, 700), 3200, "fix: resumes and dismisses (3000 + 200 pause)");
});

test("an idle toast keeps its schedule without pause inflation", () => {
  const item = { createdAt: 0, duration: 3000, pauseDuration: 0 };
  let store = { pausedAt: undefined };
  if (shouldResume(store.pausedAt)) store = endPause(store, item, 999999);
  assert.strictEqual(item.pauseDuration, 0, "guard: no pause inflation when idle");
  assert.strictEqual(scheduledDismissAt(store, item, 1000), 3000, "guard: idle toast still dismisses on schedule");
});
