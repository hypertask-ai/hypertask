const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { loadModule } = require("./helpers/loadModule.cjs");

function shownDetails({ saved, loaded, sentWithPage }) {
  const { useCardParts } = loadModule("src/hooks/General/useCardParts.ts", {
    react: React,
    "@tanstack/react-query": { useQueryClient: () => ({}) },
    "@/lib/httpClient": {},
    "@/hooks/General/useGetUserPreferences": { useGetUserPreferences: () => ({ data: { cardParts: saved }, isFetched: loaded }) },
    "@/lib/firstScreen/SurfaceContext": { useFirstScreenSurface: () => null },
  });
  const Card = () => {
    const parts = useCardParts(sentWithPage);
    return parts ? Object.keys(parts).filter((part) => parts[part]).join(" ") : "waiting";
  };
  return renderToStaticMarkup(React.createElement(Card));
}

test("a card knows its details before the settings load when the page sent them", () => {
  assert.equal(shownDetails({ loaded: false }), "waiting");
  assert.equal(shownDetails({ loaded: false, sentWithPage: ["people", "priority"] }), "people priority");
});

test("a later change in Settings wins over what the page sent", () => {
  assert.equal(shownDetails({ saved: { people: true, tags: true }, loaded: true, sentWithPage: ["people", "priority"] }), "people tags");
});
