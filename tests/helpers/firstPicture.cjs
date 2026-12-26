const React = require("react");
const { renderToString } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./loadModule.cjs");

const phone = React.createContext(false);
const classNames = { __esModule: true, default: {} };
const same = (html) => html;

function drawFirstPicture({ task, onPhone, loadedComments, viewerId = 7, scrollSetting = "Bottom", query = "", thumbButtons = false }) {
  const recall = { appShellRailAtom: true, currentUserAtom: { id: viewerId }, showTaskHistoryAtom: false };
  const FirstPicture = loadModule("src/components/PageComponents/TaskDetail/InstantTicketShell.tsx", {
    "@tanstack/react-query": { useQueryClient: () => ({ getQueryData: ([, id]) => id === task.id ? loadedComments : undefined }) },
    "@/lib/contexts/mobileContext": { MobileViewContext: phone },
    "@/lib/state": { useRecoilValue: (name) => recall[name] },
    "@/store": { appShellRailAtom: "appShellRailAtom", currentUserAtom: "currentUserAtom", showTaskHistoryAtom: "showTaskHistoryAtom" },
    "@/hooks/useFlag": { useFlag: (flag) => flag === "htpr-10923-thumb-buttons" && thumbButtons },
    "@/hooks/General/useGetUserPreferences": { useGetUserPreferences: () => ({ data: { scrollSetting, commentsStacked: true } }) },
    "@/styles/tiptap.module.scss": classNames,
    "@/styles/FileDragAndDrop.module.scss": classNames,
    "@/utils/helperFunctions/sanitizeHtml": { sanitizeDescriptionHtml: same, sanitizeAiHtml: same },
    "./CommentAndDescription/CommentContainer/CollapsedCommentPreview": { getCollapsedCommentPreview: (html) => `One line: ${JSDOM.fragment(html).textContent}` },
  }).default;
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { search: `?${query}` } } });
  try {
    const html = renderToString(React.createElement(phone.Provider, { value: onPhone }, React.createElement(FirstPicture, { task })));
    return new JSDOM(html).window.document;
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else delete globalThis.window;
  }
}

module.exports = { drawFirstPicture };
