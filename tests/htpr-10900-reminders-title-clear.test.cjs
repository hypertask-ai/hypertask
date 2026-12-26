const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { root } = require("./helpers/loadModule.cjs");

test("on a computer the Reminders title starts right of the back arrow", () => {
  const page = fs.readFileSync(path.join(root, "src/app/reminders/ReminderPageComponent.tsx"), "utf8");
  const arrow = page.slice(page.indexOf("goback_btn")).split("\n", 1)[0];
  const pixels = (name) => Number(arrow.split(`${name}: `)[1].split(/[, ]/, 1)[0]);
  const title = page.split("\n").find((line) => line.includes(">Reminders</p>"));
  const [, titleStart = "0"] = title.split("md:pl-[");
  assert.ok(24 + Number.parseInt(titleStart, 10) >= pixels("left") + pixels("width"));
});
