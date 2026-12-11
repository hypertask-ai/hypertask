import assert from "node:assert/strict";
import test from "node:test";
import Module from "node:module";
import { descriptionContainerId } from "../src/lib/constants/TaskDetail";

const extensions = (Module as unknown as { _extensions: Record<string, (module: { exports: unknown }) => void> })._extensions;
extensions[".scss"] = (module) => { module.exports = {}; };
extensions[".css"] = (module) => { module.exports = {}; };
const { inboxActionsRowClassName } = require("../src/components/PageComponents/TaskDetail/CommentAndDescription/CommentContainer/NewCommentComponent") as typeof import("../src/components/PageComponents/TaskDetail/CommentAndDescription/CommentContainer/NewCommentComponent");

const descriptionSelected = descriptionContainerId;
const selectedBoxIds = [descriptionSelected, "comment", "comment-input", "comment-3"];

test("the inbox action row never takes the selected box's class, so it never gets that box's outline", () => {
  for (const currentId of selectedBoxIds) {
    const classes = inboxActionsRowClassName(currentId, true).split(" ");
    assert.ok(!classes.includes(currentId), `${currentId} leaked into ${classes.join(" ")}`);
  }
});

test("the row keeps its layout classes", () => {
  const classes = inboxActionsRowClassName(descriptionSelected, true).split(" ");
  for (const layout of ["mb-[8px]", "flex", "items-center", "justify-evenly", "gap-[8px]", "text-text-light-gray"]) {
    assert.ok(classes.includes(layout), `missing ${layout}`);
  }
});
