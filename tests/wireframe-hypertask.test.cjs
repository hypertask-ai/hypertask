const assert = require("node:assert/strict");
const test = require("node:test");

const validatorPromise = import("../scripts/check-wireframe-hypertask.mjs");

test("rejects past wireframe mistakes: popovers, shortcut footers, cramped 380px/420px modals, purple, stale #333B47", async () => {
  const { auditWireframeHtml } = await validatorPromise;

  const popoverHtml = '<div class="account-popover" role="menu"><button>Switch</button></div>';
  assert.ok(auditWireframeHtml(popoverHtml).some((v) => v.rule === "no-popover-menu"));

  const footerAndSmallModalHtml = `
    <style>.modal-card { width: 420px; background: #333B47; color: #C668FF; }</style>
    <div class="modal-card"><div class="modal-foot">Press <kbd>1</kbd> <kbd>2</kbd> or <kbd>Esc</kbd></div></div>
  `;
  const ids = auditWireframeHtml(footerAndSmallModalHtml).map((v) => v.rule);
  assert.ok(ids.includes("no-modal-shortcut-footer"));
  assert.ok(ids.includes("no-stale-ctrlk-colors"));
  assert.ok(ids.includes("no-purple-accent"));
  assert.ok(ids.includes("ctrlk-submenu-width-560"));
});

test("accepts a canonical 560px Hypertask Ctrl+K sub-menu wireframe with no footer bar and no popovers", async () => {
  const { auditWireframeHtml } = await validatorPromise;
  const goodHtml = `
    <style>
      .ctrlk-card { width: 560px; background: #1F2125; border-radius: 4px; }
    </style>
    <div class="ctrlk-card" role="dialog" aria-label="Switch account">
      <input type="text" placeholder="Switch account or search..." />
      <button type="button">Valentin Yeo <kbd>Ctrl+Shift+1</kbd></button>
    </div>
  `;
  assert.deepEqual(auditWireframeHtml(goodHtml), []);
});
