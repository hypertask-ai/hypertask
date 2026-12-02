#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { problems, gateProblems, TABLE_FILE } from "./lib/agent-rule-check-table.cjs";

const root = new URL("../", import.meta.url);
const table = readFileSync(new URL(TABLE_FILE, root), "utf8");
const issues = [
  ...problems(readFileSync(new URL("AGENTS.md", root), "utf8"), table),
  ...gateProblems(table),
];
if (issues.length) {
  console.error(issues.join("\n"));
  process.exitCode = 1;
}
