const React = require("react");
const { renderToString } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./loadModule.cjs");

const phone = React.createContext(false);
const classNames = { __esModule: true, default: {} };
const same = (html) => html;
const commentsKey = loadModule("src/lib/constants/index.ts").default.CommentsTQPrefixKey;
const { taskDetailReadKey } = loadModule("src/lib/taskDetailReads.ts");

function memoryCache(entries) {
  const values = new Map(entries.map(([key, value]) => [JSON.stringify(key), value]));
  const listeners = new Set();
  return {
    getQueryData: (key) => values.get(JSON.stringify(key)),
    getQueryCache: () => ({ subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); } }),
    arrive: (key, value) => { values.set(JSON.stringify(key), value); listeners.forEach((listener) => listener()); },
  };
}

function firstPicture({ task, onPhone, loadedComments, loadedTicket, viewerId = 7, viewerName, scrollSetting = "Bottom", thumbButtons = false }, stubs = {}) {
  const cache = memoryCache([[[commentsKey, task.id], loadedComments], [taskDetailReadKey(viewerId, task.id), loadedTicket]]);
  const recall = { appShellRailAtom: true, currentUserAtom: { id: viewerId, displayName: viewerName }, showTaskHistoryAtom: false };
  const FirstPicture = loadModule("src/components/PageComponents/TaskDetail/InstantTicketShell.tsx", {
    "@tanstack/react-query": { useQueryClient: () => cache },
    "@/lib/contexts/mobileContext": { MobileViewContext: phone },
    "@/lib/state": { useRecoilValue: (name) => recall[name] },
    "@/store": { appShellRailAtom: "appShellRailAtom", currentUserAtom: "currentUserAtom", showTaskHistoryAtom: "showTaskHistoryAtom" },
    "@/hooks/useFlag": { useFlag: (flag) => flag === "htpr-10923-thumb-buttons" && thumbButtons },
    "@/hooks/General/useGetUserPreferences": { useGetUserPreferences: () => ({ data: { scrollSetting, commentsStacked: true } }) },
    "./PhoneTicket/PhoneTicketFields": { default: () => null },
    "@/styles/tiptap.module.scss": classNames,
    "@/styles/FileDragAndDrop.module.scss": classNames,
    "@/utils/helperFunctions/sanitizeHtml": { sanitizeDescriptionHtml: same, sanitizeAiHtml: same },
    "./CommentAndDescription/CommentContainer/CollapsedCommentPreview": { getCollapsedCommentPreview: (html) => `One line: ${JSDOM.fragment(html).textContent}` },
    ...stubs,
  }).default;
  return {
    element: React.createElement(phone.Provider, { value: onPhone }, React.createElement(FirstPicture, { task })),
    commentsArrive: (comments) => cache.arrive([commentsKey, task.id], comments),
  };
}

function drawFirstPicture({ query = "", ...options }) {
  const { element } = firstPicture(options);
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { search: `?${query}` } } });
  try {
    return new JSDOM(renderToString(element)).window.document;
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else delete globalThis.window;
  }
}

module.exports = { drawFirstPicture, firstPicture };
