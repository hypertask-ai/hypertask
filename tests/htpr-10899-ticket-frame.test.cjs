const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const sass = require("sass");
const { loadModule } = require("./helpers/loadModule.cjs");
const { drawFirstPicture } = require("./helpers/firstPicture.cjs");

const nothing = () => null;
const cn = (...parts) => parts.filter(Boolean).join(" ");
const task = { id: 42, projectId: 7049, uniqueIndex: 31, title: "Card title", section: "Doing", description_: { content: "<p>Body</p>" }, assignees: [], taskLabels: [] };

function frameAround(page, { onPhone = false } = {}) {
  const Frame = loadModule("src/components/AI_CHAT/AI_Chat_Closed_Layout.tsx", {
    "@/lib/flags/definitions/htpr-7622-ai-settings": { HTPR_7622_AI_SETTINGS_FLAG: "htpr-7622-ai-settings" },
    "@/hooks/useFlag": { useFlag: () => false },
    "next/navigation": { usePathname: () => "/inbox" },
    "lucide-react": { ChevronLeft: nothing },
    "@/components/Common/Tooltip": { default: nothing },
    "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(onPhone) },
    "@/utils/undoActions/helperFuncs": { cn },
  }).default;
  const html = renderToStaticMarkup(React.createElement(Frame, { mobileTopBarVisible: true, mobileTabBarVisible: true, onOpenAIChat: nothing },
    React.createElement("main", { dangerouslySetInnerHTML: { __html: page } })));
  const { document } = new JSDOM(html).window;
  return { frame: applied(document.querySelector("[data-ai-chat-ready]")), workspace: applied(document.querySelector("[data-ai-workspace]")) };
}

const CONDITIONS = [[/^(max-md:)?has-\[(\[[^\]]+\])\]:(.+)$/, true], [/^(max-md:)?\[&:not\(:has\((\[[^\]]+\])\)\)\]:(.+)$/, false]];
const applied = (element) => element.className.split(/\s+/).flatMap((token) => {
  for (const [pattern, wanted] of CONDITIONS) {
    const [, width = "", inside, name] = pattern.exec(token) ?? [];
    if (name) return !!element.querySelector(inside) === wanted ? [width + name] : [];
  }
  return [token];
});

for (const onPhone of [false, true]) {
  const device = onPhone ? "phone" : "desktop";

  test(`${device}: a ticket opened from the inbox can take its start position while the address still says inbox`, () => {
    const { frame, workspace } = frameAround(drawFirstPicture({ task, onPhone, query: "inboxFlow=true" }).body.innerHTML, { onPhone });
    assert.ok(frame.includes("h-auto"));
    assert.ok(!workspace.includes("overflow-x-auto"));
    assert.ok(workspace.includes("max-md:pb-0"));
  });

  test(`${device}: the inbox itself, also with a ticket in a pop-up, keeps its own one-screen frame`, () => {
    const { frame, workspace } = frameAround('<ul><li>Row</li></ul><div data-task-detail-path="/detail/project-7049/31"></div>', { onPhone });
    assert.ok(frame.includes("h-screen") && !frame.includes("h-auto"));
    assert.ok(workspace.includes("overflow-x-auto") && !workspace.includes("max-md:pb-0"));
  });
}

test("the phone's first picture keeps room for the inbox buttons only when it was opened from the inbox", () => {
  const room = (query) => drawFirstPicture({ task, onPhone: true, query }).querySelectorAll('[class~="h-[106px]"]').length;
  assert.deepEqual([room("inboxFlow=true"), room("")], [1, 0]);
});

test("the phone's first picture keeps the same room for Ask AI and New task however it was opened", () => {
  const room = (query) => drawFirstPicture({ task, onPhone: true, query, thumbButtons: true }).querySelectorAll('[class~="h-[126px]"]').length;
  assert.deepEqual([room("inboxFlow=true"), room("")], [1, 1]);
});

test("a divider in a ticket is as high in the editor as in the first picture", () => {
  const { css } = sass.compile("src/styles/tiptap.module.scss", { logger: sass.Logger.silent });
  const { window } = new JSDOM(`<style>${css}</style><div class="hellow"><div contenteditable="true" id="editor"><hr contenteditable="false"></div></div>`);
  assert.equal(window.getComputedStyle(window.document.getElementById("editor")).minHeight, "80px");
  assert.equal(parseFloat(window.getComputedStyle(window.document.querySelector("hr")).minHeight), 0);
});
