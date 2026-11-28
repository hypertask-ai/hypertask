const assert = require("node:assert/strict");
const { readFileSync, readdirSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { Linter } = require("eslint");
const { loadModule } = require("./helpers/loadModule.cjs");

const fontDirectory = path.resolve(__dirname, "../src/lib/fonts");
const newsreaderSources = (weight) => [
  { path: "./files/newsreader-latin-variable-normal.woff2", weight, style: "normal" },
  { path: "./files/newsreader-latin-variable-italic.woff2", weight, style: "italic" },
];
const expected = {
  "inter.ts": {
    inter: { src: "./files/inter-latin-variable-normal.woff2", weight: "100 900", style: "normal", variable: "--font-inter", display: "swap", preload: true },
  },
  "ibmPlexSans.ts": {
    ibmPlexSans: { src: "./files/ibm-plex-sans-latin-variable-normal.woff2", weight: "100 700", style: "normal", variable: "--font-plex", display: "swap", preload: true },
  },
  "ibmPlexMono.ts": {
    ibmPlexMono: { src: "./files/ibm-plex-mono-latin-700-normal.woff2", weight: "700", style: "normal", display: "swap" },
  },
  "newsreader.ts": {
    newsreader: { src: newsreaderSources("200 800"), variable: "--font-newsreader", display: "swap", preload: true },
    loginNewsreader: { src: [...newsreaderSources("400"), ...newsreaderSources("500")], display: "swap", adjustFontFallback: false },
  },
};

test("font loaders preserve their settings and reference committed Latin WOFF2 files", () => {
  const referenced = new Set();
  for (const filename of readdirSync(fontDirectory).filter((file) => file.endsWith(".ts"))) {
    const calls = [];
    const exports = loadModule(`src/lib/fonts/${filename}`, {
      "next/font/local": { default: (options) => { calls.push(options); return options; } },
    });
    assert.deepEqual(exports, expected[filename], filename);
    assert.deepEqual(calls, Object.values(expected[filename]), filename);
    for (const options of calls) {
      const sources = typeof options.src === "string" ? [{ path: options.src }] : options.src;
      for (const source of sources) {
        assert.equal(path.extname(source.path), ".woff2");
        const file = path.resolve(fontDirectory, source.path);
        const bytes = readFileSync(file);
        assert.deepEqual(bytes.subarray(0, 4), Buffer.from("wOF2"), source.path);
        assert.ok(bytes.length >= 10 * 1024 && bytes.length <= 120 * 1024, source.path);
        referenced.add(path.basename(file));
      }
    }
  }
  assert.deepEqual([...referenced].sort(), readdirSync(path.join(fontDirectory, "files")).sort());
  assert.equal(referenced.size, 5);
});

test("Google font imports fail in TS and TSX while local fonts pass", async () => {
  const { styleGuideLintConfig } = await import("../eslint-local-rules/style-guide.mjs");
  const linter = new Linter();
  for (const filename of ["src/lib/fonts/probe.ts", "src/app/probe.tsx"]) {
    for (const code of [
      'import { Inter } from "next/font/google";',
      'export { Inter } from "next/font/google";',
      'export * from "next/font/google";',
      'import("next/font/google");',
      'require("next/font/google");',
    ]) {
      const messages = linter.verify(code, [styleGuideLintConfig], { filename });
      assert.equal(messages.length, 1, code);
      assert.equal(messages[0].ruleId, "hypertask-style/no-google-fonts");
      assert.equal(messages[0].severity, 2);
      assert.match(messages[0].message, /next\/font\/local/);
      assert.match(messages[0].message, /src\/lib\/fonts\/files\//);
    }
    for (const code of [
      'import localFont from "next/font/local";',
      'export { default } from "next/font/local";',
      'import("next/font/local");',
      'require("next/font/local");',
      'other("next/font/google");',
    ]) {
      assert.deepEqual(linter.verify(code, [styleGuideLintConfig], { filename }), []);
    }
  }
  assert.deepEqual(linter.verify('clsx("invented-panel");', [styleGuideLintConfig], { filename: "src/lib/probe.ts" }), []);
  const jsxMessages = linter.verify('<div className="invented-panel" />;', [styleGuideLintConfig], { filename: "src/app/probe.tsx" });
  assert.ok(jsxMessages.some((message) => message.ruleId === "tailwindcss/no-custom-classname"));
});
