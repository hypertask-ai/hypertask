const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const STORAGE = "https://files.example/tasks/";

function png(width, height) {
  const bytes = Buffer.alloc(33);
  bytes.write("\x89PNG\r\n\x1a\n", 0, "latin1");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

function jpeg(width, height, orientation) {
  const exif = Buffer.alloc(36);
  exif.writeUInt16BE(0xffe1, 0);
  exif.writeUInt16BE(34, 2);
  exif.write("Exif\0\0MM\0*", 4, "latin1");
  exif.writeUInt32BE(8, 14);
  exif.writeUInt16BE(1, 18);
  exif.writeUInt16BE(0x0112, 20);
  exif.writeUInt16BE(3, 22);
  exif.writeUInt32BE(1, 24);
  exif.writeUInt16BE(orientation, 28);
  const frame = Buffer.from([0xff, 0xc0, 0, 17, 8, 0, 0, 0, 0, 3, 0, 0, 0]);
  frame.writeUInt16BE(height, 5);
  frame.writeUInt16BE(width, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), exif, frame]);
}

function saver(files) {
  const asked = [];
  const module = loadModule("src/lib/media/savePictureSizes.server.ts", {
    "@/lib/storage/hypertasksS3": {
      parseHypertasksStorageKeyFromUrl: (url) => (url.startsWith(STORAGE) ? url.slice(STORAGE.length) : null),
      getHypertasksStoragePublicUrl: (key) => STORAGE + key,
    },
  }, {
    globals: {
      fetch: async (url) => {
        asked.push(url);
        const file = files[url.slice(STORAGE.length)];
        if (file instanceof Error) throw file;
        return new Response(file ?? "gone", { status: file ? 206 : 404 });
      },
    },
  });
  return { asked, save: module.savePictureSizes };
}

test("a picture's shown size comes from its first bytes", () => {
  const { shownPictureSize } = loadModule("src/lib/media/pictureSizeFromBytes.ts", {});
  assert.deepEqual(shownPictureSize(png(1600, 900)), { width: 569, height: 320 });
  assert.deepEqual(shownPictureSize(png(120, 40)), { width: 120, height: 40 });
  assert.deepEqual(shownPictureSize(jpeg(1600, 900, 1)), { width: 569, height: 320 });
  assert.deepEqual(shownPictureSize(jpeg(1600, 900, 6)), { width: 180, height: 320 }, "a phone photo stored sideways is shown upright");
  assert.equal(shownPictureSize(png(1600, 900).subarray(0, 18)), null);
  assert.equal(shownPictureSize(Buffer.from("<svg/>")), null);
});

test("saving text writes the size into pictures from our own storage only", async () => {
  const { asked, save } = saver({ "a.png": png(1600, 900) });
  const other = '<img src="https://elsewhere.example/b.png">';
  const sized = `<img src="${STORAGE}a.png" width="10" height="10">`;
  assert.equal(
    await save(`<p>x</p><p><img src="${STORAGE}a.png" alt="A"></p>${other}${sized}`),
    `<p>x</p><p><img width="569" height="320" src="${STORAGE}a.png" alt="A"></p>${other}${sized}`,
  );
  assert.deepEqual(asked, [`${STORAGE}a.png`]);
});

test("text is saved unchanged when a picture cannot be read", async () => {
  const { save } = saver({ "slow.png": new Error("timeout"), "text.png": Buffer.from("no picture") });
  for (const name of ["slow.png", "text.png", "missing.png"]) {
    const html = `<p><img src="${STORAGE}${name}"></p>`;
    assert.equal(await save(html), html);
  }
});

test("an agent's uploaded picture is added with its size", () => {
  const { inlineAgentImages } = loadModule("src/lib/media/inlineAgentImages.ts", {});
  const attachment = { url: `${STORAGE}a.png`, fileName: "a.png", mimeType: "image/png" };
  const picture = (html) => /<img[^>]*>/.exec(html)[0];
  const sized = picture(inlineAgentImages("<p>x</p>", { enabled: true, attachments: [{ ...attachment, size: { width: 569, height: 320 } }] }));
  assert.ok(sized.includes('width="569"') && sized.includes('height="320"'));
  assert.ok(!picture(inlineAgentImages("<p>x</p>", { enabled: true, attachments: [attachment] })).includes("width"));
});
