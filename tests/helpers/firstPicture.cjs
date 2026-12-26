const React = require("react");
const { renderToString } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./loadModule.cjs");

const phone = React.createContext(false);
const classNames = { __esModule: true, default: {} };
const same = (html) => html;

function drawFirstPicture({ task, onPhone, loadedComments, viewerId = 7, scrollSetting = "Bottom", query = "" }) {
  const recall = { appShellRailAtom: true, currentUserAtom: { id: viewerId }, showTaskHistoryAtom: false };
  const FirstPicture = loadModule("src/components/PageComponents/TaskDetail/InstantTicketShell.tsx", {
    "next/navigation": { useSearchParams: () => new URLSearchParams(query) },
    "@tanstack/react-query": { useQueryClient: () => ({ getQueryData: ([, id]) => id === task.id ? loadedComments : undefined }) },
    "@/lib/contexts/mobileContext": { MobileViewContext: phone },
    "@/lib/state": { useRecoilValue: (name) => recall[name] },
    "@/store": { appShellRailAtom: "appShellRailAtom", currentUserAtom: "currentUserAtom", showTaskHistoryAtom: "showTaskHistoryAtom" },
    "@/hooks/General/useGetUserPreferences": { useGetUserPreferences: () => ({ data: { scrollSetting, commentsStacked: true } }) },
    "@/styles/tiptap.module.scss": classNames,
    "@/styles/FileDragAndDrop.module.scss": classNames,
    "@/utils/helperFunctions/sanitizeHtml": { sanitizeDescriptionHtml: same, sanitizeAiHtml: same },
    "./CommentAndDescription/CommentContainer/CollapsedCommentPreview": { getCollapsedCommentPreview: (html) => `One line: ${JSDOM.fragment(html).textContent}` },
  }).default;
  const html = renderToString(React.createElement(phone.Provider, { value: onPhone }, React.createElement(FirstPicture, { task })));
  return new JSDOM(html).window.document;
}

module.exports = { drawFirstPicture };
