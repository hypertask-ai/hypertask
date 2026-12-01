const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const FLAG = "htpr-9830-tabular-chrome-stability";
const flagStub = (on) => ({ "@/hooks/useFlag": { useFlag: (key) => key === FLAG && on } });

test("the flag is an owner and QA improvement", () => {
  const { default: flag, HTPR_9830_TABULAR_CHROME_STABILITY_FLAG: key } = loadModule("src/lib/flags/definitions/htpr-9830-tabular-chrome-stability.ts");
  assert.equal(key, FLAG);
  assert.equal(flag.key, FLAG);
  assert.equal(flag.kind, "improvement");
  assert.equal(flag.defaultMode, "OWNER_AND_QA");
  assert.equal(flag.releaseRisk.risk, "small");
});

test("the root layout marks steady chrome from the server flag without another serial await", () => {
  const layout = read("src/app/layout.tsx");
  assert.match(layout, /const \[roundedEnabled, graphite2Enabled, visibility, steadyChrome\] = await Promise\.all\(\[[\s\S]*?isFeatureEnabled\(HTPR_9830_TABULAR_CHROME_STABILITY_FLAG, themeUserId\),\s*\]\);/);
  assert.match(layout, /data-steady-chrome=\{steadyChrome \? "true" : undefined\}/);
});

test("space reservations come from the server-set root attribute so they hold from first paint", () => {
  const css = read("src/styles/globals.scss");
  const block = css.slice(css.indexOf('html[data-steady-chrome="true"] {'));
  assert.ok(block.length < css.length, "steady chrome block exists");
  for (const rule of [
    /:is\(\.kanban-column-count, \.footer_tags\) \{\s*font-variant-numeric: tabular-nums;\s*\}/,
    /\[data-archive-tab-count\] \{\s*min-width: 4ch;\s*font-variant-numeric: tabular-nums;\s*\}/,
    /\[data-ai-chat-recorder-row\]:has\(> \[data-ai-chat-stream-control\]\) \{\s*min-height: 2\.75rem;\s*\}/,
    /\[data-task-reactions-steady\] \{\s*display: flow-root;\s*min-height: 38px;\s*\}/,
  ]) assert.match(block, rule);
  assert.match(read("src/app/archived/ArchivedComp.tsx"), /<p data-archive-tab-count className=/);
});

test("the phone action row reserves the 44px control height only with the flag on", () => {
  const controls = {
    chatCleanup: false, mobileDictating: false, hasText: false, leadingControls: null, mobileModelControl: null,
    attachmentControl: null, contextControl: null, screenshotControl: null, recorder: null, streamControl: null, sendControl: null,
  };
  for (const on of [false, true]) for (const mobile of [false, true]) {
    const { AiChatComposerActionRow } = loadModule("src/components/AI_CHAT/AiChatComposerActionRow.tsx", flagStub(on));
    const html = renderToStaticMarkup(React.createElement(AiChatComposerActionRow, { ...controls, mobile }));
    const row = new JSDOM(html).window.document.querySelector("[data-ai-chat-recorder-row]");
    assert.equal(row.classList.contains("min-h-11"), on && mobile, `flag ${on}, mobile ${mobile}: ${row.className}`);
    assert.equal(Boolean(row.querySelector(":scope > [data-ai-chat-stream-control]")), mobile, "the CSS phone selector matches only the phone row");
  }
});

test("the 52px chat attachment thumbnail carries width and height only with the flag on", () => {
  const attachments = [{ fileSource: "https://files.hypertask.app/ai-chat/attachments/a.png", fileType: "image/png", fileName: "a.png" }];
  for (const on of [false, true]) {
    const { default: AttachmentView } = loadModule("src/components/Common/AttachmentsView/index.tsx", { ...flagStub(on), "@/styles/AttachmentView.scss": {} });
    const img = renderToStaticMarkup(React.createElement(AttachmentView, { attachments, active: true, compact: true })).match(/<img[^>]*>/)[0];
    assert.equal(/ width="52"/.test(img) && / height="52"/.test(img), on, img);
    assert.equal(/ width=| height=/.test(img), on, img);
  }
});

test("live counts, times and loading slots are gated on the flag", () => {
  const gated = {
    "src/components/Common/TaskRowComponents/TaskListRow.tsx": [/tabularTime && "tabular-nums"/g, 3],
    "src/components/AI_CHAT/MessageItem.tsx": [/opacity-70\$\{tabularTime \? " tabular-nums" : ""\}/g, 1],
    "src/components/Global/MobileTitleSheet.tsx": [/\$\{tabularCount \? " tabular-nums" : ""\}/g, 1],
    "src/components/Global/MobileBoardViewPicker.tsx": [/tabularCount && "tabular-nums"/g, 2],
    "src/app/archived/ArchivedComp.tsx": [/steadyTabCount \? " min-w-\[4ch\] tabular-nums" : ""/g, 1],
    "src/components/PageComponents/TaskDetail/CommentAndDescription/index.tsx": [/<div data-task-reactions-steady className=\{steadyReactions \? "flow-root min-h-\[38px\]" : undefined\}>/g, 1],
  };
  for (const [file, [pattern, count]] of Object.entries(gated)) {
    const source = read(file);
    assert.match(source, /= useFlag\(HTPR_9830_TABULAR_CHROME_STABILITY_FLAG\)/, file);
    assert.equal((source.match(pattern) ?? []).length, count, file);
  }
});
