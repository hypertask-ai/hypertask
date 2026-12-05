const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

for (const name of ["helperFunctions", "fileImageHelpers"]) {
  test(`${name} preserves file and image helper behavior`, async () => {
    const helpers = loadModule(`src/utils/helperFunctions/${name}.ts`, {
      "./inboxHelpers": {},
      "./Views/ViewsHelperFunctions": {},
      "react-image-file-resizer": { default: {} },
      "@/lib/media/heicToJpeg": { planUploadFile: async (file) => ({ file }) },
    });
    const image = { name: "photo.PNG", type: "", size: 20 };
    const document = { name: "notes.pdf", type: "application/pdf", size: 30 };
    assert.equal(helpers.isImage(image), true);
    assert.equal(helpers.isImage(document), false);
    assert.equal(helpers.isImage({ name: "photo.heic", type: "image/heic" }), false);
    assert.equal(helpers.getFileTypeFromBase64("data:image/png;base64,YQ=="), "image/png");
    assert.equal(helpers.getFileTypeFromBase64("not a data URL"), null);
    const timestamp = new Date(2024, 0, 1, 12).getTime() / 1000;
    assert.equal(helpers.convertTimestampToFormattedDate(timestamp), "January 1, 2024");
    assert.deepEqual(await helpers.processFiles([image, document], 7), [
      { id: 7, file: image }, { id: 8, file: document },
    ]);
  });
}
