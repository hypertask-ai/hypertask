const assert = require("node:assert/strict");
const test = require("node:test");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loader, React } = require("./helpers/htpr-7260-ui.cjs");

const spaceBelow = (phone) => {
  const Mobile = React.createContext(phone);
  const DescriptionContainer = loader({
    "@/lib/contexts/TaskDetail/TaskProvider": { useTaskContext: () => ({ currentTask: { id: 42 }, currentId: "" }) },
    "@/lib/contexts/mobileContext": { MobileViewContext: Mobile },
    "@/hooks/MultiPages/useDoubleTap": { useDoubleTap: () => ({}) },
    "@/lib/state": { useRecoilValue: () => ({ id: 7 }) },
    "@/store": {},
    "@/lib/demo/guest": { isGuestUser: () => false },
  })("src/components/PageComponents/TaskDetail/CommentAndDescription/DescriptionContainer/index.tsx").default;
  const { document } = new JSDOM(renderToStaticMarkup(React.createElement(DescriptionContainer, null, "Text"))).window;
  return [...document.querySelector('[data-testid="ticket-description"]').classList].filter((name) => /^(mb|my|m)-/.test(name));
};

test("the desktop description leaves the space above the first comment to the comment", () => {
  assert.deepEqual(spaceBelow(false), []);
});

test("the phone description keeps its own space", () => {
  assert.deepEqual(spaceBelow(true), ["my-3"]);
});
