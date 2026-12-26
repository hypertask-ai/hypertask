const React = require("react");
const { renderToString } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./loadModule.cjs");

const phone = React.createContext(false);
const classNames = { __esModule: true, default: {} };
const same = (html) => html;
const commentsKey = loadModule("src/lib/constants/index.ts").default.CommentsTQPrefixKey;
const { taskDetailReadKey } = loadModule("src/lib/taskDetailReads.ts");

function drawFirstPicture({ task, onPhone, loadedComments, loadedTicket, viewerId = 7, viewerName, scrollSetting = "Bottom", query = "" }) {
  const loaded = new Map([[[commentsKey, task.id], loadedComments], [taskDetailReadKey(viewerId, task.id), loadedTicket]].map(([key, value]) => [JSON.stringify(key), value]));
  const recall = { appShellRailAtom: true, currentUserAtom: { id: viewerId, displayName: viewerName }, showTaskHistoryAtom: false };
  const FirstPicture = loadModule("src/components/PageComponents/TaskDetail/InstantTicketShell.tsx", {
    "@tanstack/react-query": { useQueryClient: () => ({ getQueryData: (key) => loaded.get(JSON.stringify(key)) }) },
    "@/lib/contexts/mobileContext": { MobileViewContext: phone },
    "@/lib/state": { useRecoilValue: (name) => recall[name] },
    "@/store": { appShellRailAtom: "appShellRailAtom", currentUserAtom: "currentUserAtom", showTaskHistoryAtom: "showTaskHistoryAtom" },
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
