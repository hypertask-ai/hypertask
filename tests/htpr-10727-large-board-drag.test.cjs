const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const root = path.resolve(__dirname, "..");
const scripts = path.join(root, ".claude/skills/verify-qa/scripts");
const loadGrab = () => import(pathToFileURL(path.join(scripts, "card-grab.mjs")).href);

const VIEWPORT_HEIGHT = 900;
const cardInColumn = ({ top, scrolls = true, covered = false }) => {
  let y = top;
  const element = { contains: (hit) => hit === element };
  return {
    scrollIntoViewIfNeeded: async () => {
      if (scrolls && y > VIEWPORT_HEIGHT) y = 400;
    },
    boundingBox: async () => ({ x: 100, y, width: 300, height: 80 }),
    evaluate: async (check, point) => {
      const previous = globalThis.document;
      globalThis.document = {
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
  const grab = await grabCard({ scrollIntoViewIfNeeded: async () => {}, boundingBox: async () => null });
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
    /card\.scrollIntoViewIfNeeded\(\)[\s\S]*card\.boundingBox\(\)[\s\S]*document\.elementFromPoint[\s\S]*page\.mouse\.down\(\)/,
  );
});
