const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const root = path.resolve(__dirname, "..");
const scripts = path.join(root, ".claude/skills/verify-qa/scripts");
const loadGrab = () => import(pathToFileURL(path.join(scripts, "card-grab.mjs")).href);

const VIEWPORT_HEIGHT = 900;
const cardInColumn = ({ top, scrolls = true, covered = false, mountsAfter = 0 }) => {
  let y = top;
  let mountChecks = 0;
  const element = { contains: (hit) => hit === element, getAttribute: () => "board" };
  const styleOf = (contextId) => ({ getAttribute: () => contextId });
  return {
    scrollIntoViewIfNeeded: async () => {
      if (scrolls && y > VIEWPORT_HEIGHT) y = 400;
    },
    boundingBox: async () => ({ x: 100, y, width: 300, height: 80 }),
    evaluate: async (check, point) => {
      const previous = globalThis.document;
      globalThis.document = {
        querySelectorAll: () => (mountChecks++ < mountsAfter ? [styleOf("other")] : [styleOf("other"), styleOf("board")]),
        elementFromPoint: (_x, pointY) => (pointY < VIEWPORT_HEIGHT && !covered ? element : null),
      };
      try {
        return check(element, point);
      } finally {
        globalThis.document = previous;
      }
    },
  };
};

test("a card below the fold of a tall column is scrolled in before it is measured", async () => {
  const { grabCard } = await loadGrab();
  const grab = await grabCard(cardInColumn({ top: 4000 }));
  assert.equal(grab.reachable, true);
  assert.deepEqual(grab.point, { x: 250, y: 440 });
  assert.equal(grab.boxBeforeScroll.y, 4000);
});

test("the press waits for this board's own drag layer to mount", async () => {
  const { grabCard } = await loadGrab();
  const wait = { attempts: 4, delayMs: 1 };
  assert.equal((await grabCard(cardInColumn({ top: 100, mountsAfter: 2 }), wait)).reachable, true);
  const never = await grabCard(cardInColumn({ top: 100, mountsAfter: 100 }), wait);
  assert.equal(never.reachable, false);
  assert.equal(never.reason, "drag layer never mounted");
});

test("a press that would miss the card is reported instead of read as a broken drag", async () => {
  const { grabCard } = await loadGrab();
  for (const card of [cardInColumn({ top: 4000, scrolls: false }), cardInColumn({ top: 100, covered: true })]) {
    const grab = await grabCard(card);
    assert.equal(grab.reachable, false);
    assert.match(grab.reason, /covered or off screen/);
  }
});

test("a card without a box is reported", async () => {
  const { grabCard } = await loadGrab();
  const grab = await grabCard({ evaluate: async () => true, scrollIntoViewIfNeeded: async () => {}, boundingBox: async () => null });
  assert.equal(grab.reachable, false);
  assert.equal(grab.reason, "card has no box");
});

test("both drag drivers prove the grab before pressing the mouse", () => {
  const drive = fs.readFileSync(path.join(scripts, "board-drive-live.mjs"), "utf8");
  const journeys = fs.readFileSync(path.join(root, "e2e/smoke/journeys.spec.ts"), "utf8");
  const journey = journeys.slice(journeys.indexOf("idTag('drag-card')"), journeys.indexOf("test(`reply in inbox`"));
  assert.match(drive, /await grabCard\(card\)[\s\S]*page\.mouse\.down\(\)/);
  assert.match(
    journey,
    /data-rfd-always[\s\S]*card\.scrollIntoViewIfNeeded\(\)[\s\S]*card\.boundingBox\(\)[\s\S]*document\.elementFromPoint[\s\S]*page\.mouse\.down\(\)/,
  );
});
