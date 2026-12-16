const assert = require("node:assert/strict");
const test = require("node:test");

const load = () => import("../scripts/check-repeat-ui-patterns.mjs");
const PADDING_FIX = "Remove p-0 when using directional padding; Bootstrap .p-0 !important overrides it";
const THUMB_FIX = "Add left-0 to absolute switch thumbs inside <button> so centered button text-align does not shift the thumb";

test("HTPR-10373: p-0 with directional padding fails and removing p-0 passes", async () => {
  const { repeatUiFindings } = await load();
  const bug = `<button className={\`flex items-center @md:pr-[10px] @lg:pr-[15px] p-0 text-left\`} />`;
  const findings = repeatUiFindings(bug, "src/components/notifications/inboxSplit/SplitTitle.tsx");
  assert.equal(findings.length, 1);
  assert.equal(findings[0].message, PADDING_FIX);
  const fixed = bug.replace(" p-0", "");
  assert.deepEqual(repeatUiFindings(fixed, "src/components/notifications/inboxSplit/SplitTitle.tsx"), []);
});

test("HTPR-10373: plain directional padding and variants all fail, unrelated classes pass", async () => {
  const { repeatUiFindings } = await load();
  for (const className of ["p-0 pr-2", "p-0 px-4", "p-0 md:pt-3", "p-0 @md:pr-[10px]", "p-0 hover:py-2"]) {
    const findings = repeatUiFindings(`<div className="${className}" />`, "src/components/Probe.tsx");
    assert.equal(findings.length, 1, className);
    assert.equal(findings[0].message, PADDING_FIX);
  }
  for (const className of ["p-0 p-2", "p-0 text-left", "md:p-0 md:pr-2", "[&_pre_code]:p-0 [&_ol]:pl-6"]) {
    assert.deepEqual(repeatUiFindings(`<div className="${className}" />`, "src/components/Probe.tsx"), [], className);
  }
});

test("HTPR-10409: absolute switch thumb translating without left anchor fails and left-0 passes", async () => {
  const { repeatUiFindings } = await load();
  const bug = `<button type="button" role="switch"><span className="relative h-[18px] w-[32px]"><span className={\`absolute top-[2px] h-[14px] w-[14px] transition-transform \${on ? "translate-x-[16px]" : "translate-x-[2px]"}\`} /></span></button>`;
  const findings = repeatUiFindings(bug, "src/components/Modals/ViewModals/ManageViewsModals.tsx");
  assert.equal(findings.length, 1);
  assert.equal(findings[0].message, THUMB_FIX);
  const fixed = bug.replace("absolute top-[2px]", "absolute left-0 top-[2px]");
  assert.deepEqual(repeatUiFindings(fixed, "src/components/Modals/ViewModals/ManageViewsModals.tsx"), []);
});

test("HTPR-10409: left-[...] anchors pass and non-button switches are out of scope", async () => {
  const { repeatUiFindings } = await load();
  const anchored = `<button role="switch"><span className="relative"><span className={cn("absolute left-[2px] top-[2px] transition-transform", checked && "translate-x-3")} /></span></button>`;
  assert.deepEqual(repeatUiFindings(anchored, "src/components/Probe.tsx"), []);
  const divSwitch = `<div role="switch"><span className="absolute top-[2px] translate-x-[16px]" /></div>`;
  assert.deepEqual(repeatUiFindings(divSwitch, "src/components/Probe.tsx"), []);
});

test("HTPR-9610: mutually exclusive padding branches do not conflict", async () => {
  const { repeatUiFindings } = await load();
  const responsive = `<input className={isMobile ? "px-4 py-0" : "p-0"} />`;
  assert.deepEqual(repeatUiFindings(responsive, "src/components/Probe.tsx"), []);
});

test("HTPR-9610: conditional padding inside template and cn still flags real conflicts", async () => {
  const { repeatUiFindings } = await load();
  const templateConflict = `<div className={\`p-0 \${cond ? "px-4" : ""}\`} />`;
  assert.equal(repeatUiFindings(templateConflict, "src/components/Probe.tsx").length, 1);
  const cnConflict = `<div className={cn("p-0", cond ? "px-4" : "")} />`;
  assert.equal(repeatUiFindings(cnConflict, "src/components/Probe.tsx").length, 1);
  const staticConflict = `<div className="p-0 @md:pr-[10px]" />`;
  assert.equal(repeatUiFindings(staticConflict, "src/components/Probe.tsx").length, 1);
});

test("the changed-files ratchet allows untouched legacy debt and fails a new violation", async () => {
  const { newRepeatUiFindings } = await load();
  const legacy = `<button role="switch"><span className="absolute top-[2px] translate-x-[16px]" /></button>`;
  assert.deepEqual(newRepeatUiFindings(legacy, legacy, "src/components/Legacy.tsx"), []);
  assert.equal(newRepeatUiFindings(legacy, `${legacy}\n${legacy}`, "src/components/Legacy.tsx").length, 1);
  assert.equal(newRepeatUiFindings(null, legacy, "src/components/New.tsx").length, 1);
});
