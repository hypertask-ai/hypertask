import type { ProjectId } from "@/lib/ids";
import type { ShippedTicket } from "./entries";

export const DIGEST_PROJECT_ID = 15 as ProjectId;
const NO_FLAG_SECTION_TITLE = "No Flag";
export const RELEASE_SECTION_TITLES = ["Flag: Everyone", NO_FLAG_SECTION_TITLE];
export const REVERTED_SECTION_TITLES = ["Flag: Off"];
export const ALARM_PROJECT_ID = 11514;
export const ALARM_SECTION_TITLE = "Backlog";
export const ALARM_LABEL_VALUES = ["CI", "Hypertask CI"];
export const ALARM_PRIORITY_INDEX = 1;

const INTERNAL_LABELS = new Set([
  "agent",
  "agents",
  "agent-fleet",
  "agent features",
  "agent-first 🤖",
  "agent feedback",
  "agent-feedback",
  "ai code enablement",
  "ai cost",
  "ai-feedback",
  "anthropic-standards",
  "api",
  "auto-error",
  "build",
  "ci",
  "cli",
  "cli-mcp-ai",
  "e2b",
  "error log",
  "error messages",
  "ht agy shell",
  "ht verification",
  "implicit state machines",
  "infra",
  "mcp",
  "prod-error",
  "qa ✅",
  "qa-fixture",
  "qa-runner",
  "refactor",
  "tooling",
  "verify-fleet",
  "wasted runs",
]);
const INTERNAL_LABEL_PREFIXES = ["cursor ", "runner ", "runner-"];
const FLAG_SECTION = /^flag:\s*/i;
const UNRELEASED_FLAG_LABELS = new Set([
  "flag:qa-only",
  "flag:off",
  "flag:internal",
  "flag:owner-only",
]);
const FEATURE_LABEL = /^feature\b/i;
const BUG_LABEL = /^bug\b/i;
const FEATURE_TITLE = /^(?:[A-Z][A-Z0-9]*-\d+\s+)?\[FEATURE\]/i;
const NON_FEATURE_TITLE =
  /^(?:[A-Z][A-Z0-9]*-\d+\s+)?(?:\[[^\]]*\]\s*)*\[(?:BUGFIX|BUG|FIX|IMPROVE|REFACTOR|INFRA|SPEED|SECURITY|CI|QA|DOCS|CHORE|TEST)\]/i;
const INTERNAL_TITLES = [
  /^agent feedback\b/i,
  /\bOpenAPI\b/i,
  /\bESLint\b/i,
  /\bTLA\+/i,
  /\bbranded core domain\b/i,
  /\bsilent error catch(?:es)?\b/i,
  /\bverification skills?\b/i,
  /\bfeature map\b/i,
  /\bPostHog\b/i,
  /\bTurbopuffer\b/i,
  /\bauto-updater\b/i,
  /\bdirect Google API credits?\b/i,
  /\bdirect Anthropic\b/i,
  /\bsmoke tests?\b/i,
  /\bwatchdog\b/i,
  /\bbenchmarks?\b/i,
  /\bMCP server\b/i,
  /\bREST and MCP\b/i,
  /\bRust CLI\b/i,
  /\bcode mode sandbox\b/i,
  /\bmodel\s*watch\b/i,
  /modelwatchrollup/i,
  /\bautomatically update\b.*\bmodels?\b/i,
];

function isInternalTitle(title: string): boolean {
  return INTERNAL_TITLES.some((pattern) => pattern.test(title));
}

export type ReleaseEventRow = {
  timestamp: Date;
  from?: string | null;
  task: {
    uniqueIndex: number;
    title: string;
    description: string;
    section: string;
    deletedAt: Date | null;
    taskLabels: { label: { value: string | null } }[];
  };
};

export function isInternalLabel(value: string): boolean {
  const normalised = value.trim().toLowerCase();
  return (
    INTERNAL_LABELS.has(normalised) ||
    INTERNAL_LABEL_PREFIXES.some((prefix) => normalised.startsWith(prefix))
  );
}

export function isEndUserFeature(title: string, labelValues: readonly string[]): boolean {
  const trimmed = title.trim();
  const optedIn =
    FEATURE_TITLE.test(trimmed) || labelValues.some((value) => FEATURE_LABEL.test(value.trim()));
  return (
    optedIn &&
    !NON_FEATURE_TITLE.test(trimmed) &&
    !labelValues.some((value) => BUG_LABEL.test(value.trim())) &&
    !labelValues.some(isInternalLabel) &&
    !isInternalTitle(trimmed)
  );
}

function labelValuesOf(task: ReleaseEventRow["task"]): string[] {
  return task.taskLabels
    .map((entry) => entry.label?.value ?? "")
    .filter((value): value is string => Boolean(value));
}

function isRetiredFlag({ from, task }: ReleaseEventRow): boolean {
  if (task.section !== NO_FLAG_SECTION_TITLE) return false;
  return (
    FLAG_SECTION.test(from ?? "") ||
    labelValuesOf(task).some((value) => UNRELEASED_FLAG_LABELS.has(value.trim().toLowerCase()))
  );
}

export function toShippedTickets(rows: readonly ReleaseEventRow[]): ShippedTicket[] {
  const retired = new Set(rows.filter(isRetiredFlag).map((row) => row.task.uniqueIndex));
  const released = new Map<number, ShippedTicket>();

  for (const row of rows) {
    const task = row.task;
    if (!task || task.deletedAt) continue;
    if (retired.has(task.uniqueIndex)) continue;
    if (REVERTED_SECTION_TITLES.includes(task.section)) continue;
    if (!isEndUserFeature(task.title, labelValuesOf(task))) continue;
    if (released.has(task.uniqueIndex)) continue;
    released.set(task.uniqueIndex, {
      uniqueIndex: task.uniqueIndex,
      title: task.title,
      description: task.description,
      releasedAt: new Date(row.timestamp),
      kind: "feature",
    });
  }

  return [...released.values()].sort(
    (left, right) => left.releasedAt.getTime() - right.releasedAt.getTime(),
  );
}
