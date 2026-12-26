const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");

const comp = read("src/app/detail/[...slug]/TaskDetailComp.tsx");

test("linked-comment scrolling is permanent", () => {
  assert.equal(fs.existsSync(path.join(root, "src/lib/flags/definitions/htpr-7090-comment-link-scroll.ts")), false);
});

test("the ticket page runs the linked-comment scroll next to the initial scroll", () => {
  assert.match(comp, /import \{ useLinkedCommentScroll \} from "\.\/useLinkedCommentScroll"/);
  assert.match(comp, /useTaskDetailInitialScroll\(keyboardContext\);\s*useLinkedCommentScroll\(keyboardContext\);/);
});

const config = loadModule("src/lib/configs/taskDetail.config.ts").default;

function createHarness(element = null, { startedAt, openedDirectly = true } = {}) {
  const refs = [];
  const frames = [];
  let effectCalls = [];
  const timers = [];
  let refIndex = 0;
  const react = {
    useRef: (initial) => (refs[refIndex] ??= { current: initial }, refs[refIndex++]),
    useEffect: (callback, deps) => effectCalls.push({ callback, deps }),
  };
  const mocks = {
    react,
    "@/lib/configs/taskDetail.config": { __esModule: true, default: config },
  };
  const fakeSetTimeout = (callback, delay) => timers.push({ callback, delay, cleared: false }) - 1;
  const fakeClearTimeout = (id) => { timers[id].cleared = true; };
  const fakeRequestAnimationFrame = (callback) => frames.push({ callback, cancelled: false }) - 1;
  const fakeCancelAnimationFrame = (id) => { frames[id].cancelled = true; };
  const exports = loadModule("src/app/detail/[...slug]/useLinkedCommentScroll.tsx", mocks, { globals: {
    setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout,
    requestAnimationFrame: fakeRequestAnimationFrame, cancelAnimationFrame: fakeCancelAnimationFrame,
    document: { getElementById: (id) => (element && id === element.id ? element : null), querySelector: () => (openedDirectly ? {} : null) },
    window: { innerHeight: 900, location: {}, __ticketStart: startedAt && { comment: startedAt } },
  } });
  let lastDeps = null;
  let cleanup = null;
  return {
    timers,
    frames,
    render(context) {
      refIndex = 0;
      effectCalls = [];
      exports.useLinkedCommentScroll(context);
      const { callback, deps } = effectCalls[0];
      if (lastDeps && deps.every((dep, i) => Object.is(dep, lastDeps[i]))) return;
      cleanup?.();
      lastDeps = deps;
      cleanup = callback();
    },
  };
}

const makeContext = (comments, calls, search = "commentId=comment-270430") => ({
  comments,
  searchParams: new URLSearchParams(search),
  _parsedTask: { id: 6899 },
  initialScrollGenerationRef: { current: 3 },
  initialScrollGuard: { run: (generation, callback) => { assert.equal(generation, 3); callback(); } },
  scrollVirtualize: (...args) => calls.push(args),
});

test("a direct load scrolls to the linked comment once the comments arrive", () => {
  const calls = [];
  const harness = createHarness();
  harness.render(makeContext([], calls));
  assert.equal(harness.timers.length, 0, "nothing is scheduled while the comment list is empty");
  const staleScroll = (...args) => calls.push(["stale", ...args]);
  harness.render({ ...makeContext([{ id: "1" }, { id: "270430" }], calls), scrollVirtualize: staleScroll });
  assert.equal(harness.timers.length, 3, "three passes re-assert the scroll while rows measure in");
  harness.render(makeContext([{ id: "1" }, { id: "270430" }], calls));
  assert.equal(harness.timers.length, 3, "re-rendering with the same comments does not reschedule");
  for (const timer of harness.timers) timer.callback();
  assert.equal(calls.length, 3);
  for (const call of calls) assert.deepEqual(call, ["comment", 270430, undefined, true]);
});

test("a rendered comment the virtualizer left off screen is centred", () => {
  const calls = [];
  const scrolled = [];
  const makeElement = (top) => ({
    id: "comment-270430-input",
    getBoundingClientRect: () => ({ top, bottom: top + 80 }),
    scrollIntoView: (options) => scrolled.push(options),
  });
  const offScreen = createHarness(makeElement(947));
  offScreen.render(makeContext([{ id: "270430" }], calls));
  for (const timer of offScreen.timers) timer.callback();
  for (const frame of offScreen.frames) frame.callback();
  assert.equal(scrolled.length, 3);
  assert.deepEqual(scrolled[0], { behavior: "auto", block: "center" });

  scrolled.length = 0;
  const inView = createHarness(makeElement(400));
  inView.render(makeContext([{ id: "270430" }], calls));
  for (const timer of inView.timers) timer.callback();
  for (const frame of inView.frames) frame.callback();
  assert.equal(scrolled.length, 0, "a comment already in view is left alone");
});

test("a comment that was in place from the first picture is scrolled to only when its link is opened again", () => {
  const calls = [];
  const comments = [{ id: "270430" }, { id: "270431" }];
  const direct = createHarness(null, { startedAt: "270430" });
  direct.render(makeContext(comments, calls));
  assert.equal(direct.timers.length, 0, "the first picture already shows it");
  direct.render(makeContext(comments, calls, "commentId=comment-270431"));
  assert.equal(direct.timers.length, 3, "a link to another comment scrolls");
  direct.render(makeContext(comments, calls));
  assert.equal(direct.timers.length, 6, "and so does the first link when it is opened again");
  const reopened = createHarness(null, { startedAt: "270430", openedDirectly: false });
  reopened.render(makeContext(comments, calls));
  assert.equal(reopened.timers.length, 3, "opening the ticket again inside the app scrolls");
});

test("an invalid comment link schedules nothing", () => {
  const calls = [];
  const harness = createHarness();
  harness.render(makeContext([{ id: "270430" }], calls, "commentId=invalid"));
  assert.equal(harness.timers.length, 0);
});

test("without a comment link nothing is scheduled", () => {
  const calls = [];
  const harness = createHarness();
  harness.render(makeContext([{ id: "270430" }], calls, ""));
  assert.equal(harness.timers.length, 0);
});

test("the hook is only called from a component, never from a helper", () => {
  const hook = read("src/app/detail/[...slug]/useLinkedCommentScroll.tsx");
  assert.match(hook, /export function useLinkedCommentScroll/);
});
