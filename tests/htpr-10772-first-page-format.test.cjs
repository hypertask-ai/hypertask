const test = require("node:test");
const assert = require("node:assert/strict");
const { drawFirstPicture } = require("./helpers/firstPicture.cjs");

const task = {
  id: 42, projectId: 7049, uniqueIndex: 31, ticketNumber: "qasa-31", title: "Card title", section: "Doing",
  description_: { content: "<h2>Problem</h2>\n<p>The client&#39;s list is empty.</p>\n<ul><li><p>First step</p></li></ul>" },
  createdAt: "2026-12-01T10:00:00.000Z", priority: { priority_index: 1, Priority_Value: "Urgent" },
  assignees: [], taskLabels: [{ label: { value: "Bug" } }],
};

const drawFirstPage = (onPhone) => drawFirstPicture({ task, onPhone });

for (const onPhone of [false, true]) {
  test(`${onPhone ? "phone" : "desktop"}: a ticket opened from a list keeps its headings, paragraphs and lists from the first moment`, () => {
    const page = drawFirstPage(onPhone);
    assert.equal(page.querySelector("h2")?.textContent, "Problem");
    assert.equal(page.querySelector("li")?.textContent, "First step");
    const paragraphs = [...page.querySelectorAll("p")].map((paragraph) => paragraph.textContent);
    assert.ok(paragraphs.includes("The client's list is empty."), "the text is not one flat block and shows no raw codes");
  });

  test(`${onPhone ? "phone" : "desktop"}: the details card is there with its rows from the first moment`, () => {
    const details = drawFirstPage(onPhone).querySelector("[data-task-properties-rail]");
    assert.ok(details, "the details card is drawn");
    for (const text of ["ID", "QASA-31", "Status", "Doing", "Priority", "Urgent", "Tags", "Bug"]) {
      assert.ok(details.textContent.includes(text), `${text} is shown`);
    }
  });
}
