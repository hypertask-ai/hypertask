const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadModule } = require("./helpers/loadModule.cjs");

const flagKey = "htpr-9901-board-card-bounce";
const rendering = loadModule("src/lib/boardStartup/mobileProgressiveRendering.ts");
const { fittedTaskCardHeight } = loadModule("src/lib/boardStartup/taskCardHeight.ts");
const { EMPTY_CARD_PARTS } = loadModule("src/lib/kanban/cardParts.ts");

const LoadingFallback = "next/dynamic loader with the 76px fallback";
const LoadedCard = "the task module already in memory";

test("once the task module is loaded, cards draw it directly instead of the 76px loading fallback", () => {
  assert.equal(typeof rendering.readyBoardTaskRenderer, "function");
  assert.equal(rendering.readyBoardTaskRenderer({ fallback: LoadingFallback, loaded: LoadedCard, ready: true }), LoadedCard);
  assert.equal(rendering.readyBoardTaskRenderer({ fallback: LoadingFallback, loaded: LoadedCard, ready: false }), LoadingFallback);
  assert.equal(rendering.readyBoardTaskRenderer({ fallback: LoadingFallback, loaded: null, ready: true }), LoadingFallback);
});

test("a cold board holds its cards until the card parts are known, a server-seeded board never does", () => {
  assert.equal(typeof rendering.boardCardsCanDraw, "function");
  assert.equal(rendering.boardCardsCanDraw({ seeded: false, cardParts: null }), false);
  assert.equal(rendering.boardCardsCanDraw({ seeded: false, cardParts: EMPTY_CARD_PARTS }), true);
  assert.equal(rendering.boardCardsCanDraw({ seeded: true, cardParts: null }), true);
});

test("before the subtask setting query settles, loading cards use the board's own setting and keep the parent row", () => {
  assert.equal(typeof rendering.knownSubtaskSetting, "function");
  const fromProject = () => "Flattened_Card";
  assert.equal(rendering.knownSubtaskSetting([], fromProject), "Flattened_Card");
  assert.equal(rendering.knownSubtaskSetting(undefined, fromProject), "Flattened_Card");
  assert.equal(rendering.knownSubtaskSetting("None", fromProject), "None");
  const child = { title: "HTPR-7381 renamed 1794679849758141106", priority: "High", parentTask: { id: 2 } };
  const parts = { ...EMPTY_CARD_PARTS, priority: true };
  const height = (subtaskSetting) => fittedTaskCardHeight(child, { parts, isMobile: true, collapseEmptyRow: true, subtaskSetting });
  assert.equal(height(rendering.knownSubtaskSetting([], fromProject)), 118);
});

test("the bugfix flag is on for everyone", () => {
  const file = `src/lib/flags/definitions/${flagKey}.ts`;
  assert.ok(fs.existsSync(path.join(__dirname, "..", file)), `${file} exists`);
  const flag = loadModule(file);
  assert.equal(flag.default.key, flagKey);
  assert.equal(flag.default.kind, "bugfix");
  assert.equal(flag.default.defaultMode, "EVERYONE");
  assert.equal(flag.default.shippedOn, "2026-12-03");
  assert.equal(flag.default.releaseRisk.risk, "small");
});
