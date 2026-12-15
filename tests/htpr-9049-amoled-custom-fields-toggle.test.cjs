const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

const MODAL = "src/components/Modals/CustomField/ManageCustomFieldsModal.tsx";
const SETTINGS = "src/components/Modals/Settings/SettingsToggle.tsx";
const AMOLED_CHECKED = /amoledToggle && checked && "\[\.amoled_&]:bg-shadcn-primary"/;

function inlineToggleSource(source) {
  const start = source.indexOf("function InlineToggle(");
  assert.notEqual(start, -1, "InlineToggle must exist");
  const end = source.indexOf("\nexport default", start);
  return source.slice(start, end === -1 ? undefined : end);
}

test("Manage custom fields toggle uses the same AMOLED neutral checked track as Settings toggles", () => {
  const modal = read(MODAL);
  const settings = read(SETTINGS);
  const inlineToggle = inlineToggleSource(modal);

  assert.match(settings, AMOLED_CHECKED);
  assert.match(inlineToggle, AMOLED_CHECKED);
  assert.match(modal, /import \{ useFlag \} from "@\/hooks\/useFlag";/);
  assert.match(modal, /import \{ HTPR_9027_AMOLED_TOGGLE_FLAG \} from "@\/lib\/flags\/definitions\/htpr-9027-amoled-toggle";/);
  assert.match(inlineToggle, /const amoledToggle = useFlag\(HTPR_9027_AMOLED_TOGGLE_FLAG\);/);
});

test("Manage custom fields toggle keeps its non-AMOLED colours and square-corners classes", () => {
  const inlineToggle = inlineToggleSource(read(MODAL));

  assert.match(inlineToggle, /checked \? "bg-hypertasks-green" : "bg-hover-active"/);
  assert.equal((inlineToggle.match(/\.amoled_&/g) || []).length, 1);
  assert.match(inlineToggle, /rounded-full \[\.ht-square-corners_&\]:rounded-\[4px\]/);
  assert.match(inlineToggle, /rounded-full \[\.ht-square-corners_&\]:rounded-\[2px\]/);
});
