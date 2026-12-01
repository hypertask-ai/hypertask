const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

for (const [file, exportName, src, variable] of [
  ["src/lib/fonts/inter.ts", "inter", "./files/inter-latin-variable-normal.woff2", "--font-inter"],
  ["src/lib/fonts/newsreader.ts", "newsreader", [
    { path: "./files/newsreader-latin-variable-normal.woff2", weight: "200 800", style: "normal" },
    { path: "./files/newsreader-latin-variable-italic.woff2", weight: "200 800", style: "italic" },
  ], "--font-newsreader"],
  ["src/lib/fonts/ibmPlexSans.ts", "ibmPlexSans", "./files/ibm-plex-sans-latin-variable-normal.woff2", "--font-plex"],
]) {
  test(`${file} asks Next to preload its local latin cuts`, () => {
    const options = loadModule(file, { "next/font/local": { default: value => value } })[exportName];
    assert.ok(options, `${file} exports ${exportName}`);
    assert.equal(options.preload, true);
    assert.deepEqual(options.src, src);
    assert.equal(options.variable, variable);
    assert.equal(options.display, "swap");
  });
}
