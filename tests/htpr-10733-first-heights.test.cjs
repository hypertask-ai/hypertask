const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const postcss = require("postcss");
const sass = require("sass");
const { chromium } = require("@playwright/test");
const { root } = require("./helpers/loadModule.cjs");

const css = sass.compile(path.join(root, "src/styles/globals.scss"), {
  loadPaths: [path.join(root, "src/styles"), path.join(root, "node_modules")],
  silenceDeprecations: ["import"],
}).css;

const declared = (property) => {
  const found = [];
  postcss.parse(css).walkDecls(property, (decl) => {
    const media = decl.parent.parent.type === "atrule" ? decl.parent.parent.params : "";
    found.push({ selector: decl.parent.selector, media, value: decl.value.replace(/\s+/g, " ") });
  });
  return found;
};

test("the shortcut bar's height is known to the styles before the bar measures itself", () => {
  assert.deepEqual(declared("--quick-tips-h"), [
    { selector: "html:has(.quick-tips-bar)", media: "(min-width: 1024px)", value: "29px" },
  ]);
});

test("the phone page reserves the bottom tabs' real height before they measure themselves", () => {
  const [chrome] = declared("--mobile-chrome-h");
  assert.equal(
    chrome.value,
    "calc( var(--mobile-top-bar-h) + var(--mobile-dock-h, calc(65px + env(safe-area-inset-bottom, 0px))) )",
  );
});

const browserMissing = !fs.existsSync(chromium.executablePath()) && "Playwright browser not installed";

test("columns have the same height before and after the bar measures itself", { skip: browserMissing }, async () => {
  const browser = await chromium.launch();
  try {
    const heights = async (width, bar) => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      await page.setContent(
        `<!doctype html><style>${css}</style><div id="sectionsContainer"></div>${bar ? '<div class="quick-tips-bar"></div>' : ""}`,
      );
      return page.evaluate(() => {
        const height = () => document.getElementById("sectionsContainer").getBoundingClientRect().height;
        const first = height();
        document.documentElement.style.setProperty("--quick-tips-h", "29px");
        return { first, measured: height() };
      });
    };
    const open = await heights(1440, true);
    assert.equal(open.first, open.measured);
    assert.equal((await heights(1440, false)).first, open.first + 29);
    assert.equal((await heights(390, true)).first, open.first + 29);
  } finally {
    await browser.close();
  }
});
