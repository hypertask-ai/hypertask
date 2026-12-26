import { plainPageName, plainProblem } from "../errors/plainIncident.ts";
import { MAX_CHECK_TEXT_LENGTH, dropBlockquotes, stripTags } from "../text/safeHtmlText.ts";

export const PLAIN_LANGUAGE_TICKET_LABELS: readonly string[] = [
  "What's wrong or wanted",
  "Who it affects",
  "Recommended course and why",
  "What Valentin must decide",
  "How to undo",
];

const TEMPLATE_DOC = "docs/ticket-template.md";

function labelPattern(label: string): RegExp {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return new RegExp(`(?:^|\\s)${escaped}\\s*:(?=\\s)`, "i");
}

function openingLabelPattern(label: string): RegExp {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return new RegExp(`^\\s*${escaped}\\s*:(?=\\s)`, "i");
}

function structuredText(html: string): string {
  return stripTags(dropBlockquotes(html)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n"))
    .replace(/&nbsp;/gi, " ")
    .replace(/&#x27;/gi, "'")
    .replace(/&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}

export class PlainLanguageTicketError extends Error {
  missing: string[];

  constructor(missing: string[], message = plainLanguageTicketRefusalMessage(missing)) {
    super(message);
    this.missing = missing;
  }
}

export function assertPlainLanguageTicketBlock(html: unknown): void {
  if (typeof html === "string" && html.length > MAX_CHECK_TEXT_LENGTH) {
    throw new PlainLanguageTicketError([], `Ticket description must be within ${MAX_CHECK_TEXT_LENGTH} characters.`);
  }
  if (!hasPlainLanguageTicketBlock(html ?? "")) {
    throw new PlainLanguageTicketError(missingPlainLanguageTicketLabels(html ?? ""));
  }
}

export function hasPlainLanguageTicketBlock(html: unknown): boolean {
  if (typeof html !== "string" || html.length > MAX_CHECK_TEXT_LENGTH || !html.trim()) return false;
  const source = structuredText(html);
  const trimmed = source.trimStart();
  const opener = openingLabelPattern(PLAIN_LANGUAGE_TICKET_LABELS[0]);
  const atStart = trimmed.match(opener);
  if (!atStart || atStart.index !== 0) return false;
  return PLAIN_LANGUAGE_TICKET_LABELS.every((label) => labelPattern(label).test(source));
}

export function missingPlainLanguageTicketLabels(html: unknown): string[] {
  if (typeof html !== "string" || html.length > MAX_CHECK_TEXT_LENGTH || !html.trim()) return [...PLAIN_LANGUAGE_TICKET_LABELS];
  const source = structuredText(html);
  return PLAIN_LANGUAGE_TICKET_LABELS.filter((label) => !labelPattern(label).test(source));
}

export function plainLanguageTicketRefusalMessage(missing?: readonly string[]): string {
  const list = (missing?.length ? missing : PLAIN_LANGUAGE_TICKET_LABELS).join(", ");
  return (
    `Ticket description must open with the plain-language block from ${TEMPLATE_DOC} ` +
    `(missing: ${list}). Put ids, paths and logs below a divider.`
  );
}

function escapeHtml(value: unknown): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;");
}

export function renderPlainLanguageTicketDescription(fields: Record<string, unknown> = {}): string {
  const values: Record<string, unknown> = {
    "What's wrong or wanted": fields.whatWrongOrWanted ?? "",
    "Who it affects": fields.whoItAffects ?? "",
    "Recommended course and why": fields.recommendedCourseAndWhy ?? "",
    "What Valentin must decide": fields.whatValentinMustDecide ?? "",
    "How to undo": fields.howToUndo ?? "",
  };
  const parts = PLAIN_LANGUAGE_TICKET_LABELS.map(
    (label) => `<p><strong>${label}:</strong> ${escapeHtml(values[label])}</p>`,
  );
  return `${parts.join("")}<hr>`;
}

type IncidentAlert = {
  plain_language_ticket?: Record<string, string> | null;
  users?: unknown;
  unidentified_hits?: unknown;
  count?: unknown;
  message?: unknown;
  incident_title?: unknown;
  url?: unknown;
} | null | undefined;

export function plainLanguageIncidentFields(alert: IncidentAlert): Record<string, string> {
  if (alert?.plain_language_ticket && typeof alert.plain_language_ticket === "object") {
    return alert.plain_language_ticket;
  }
  const users = alert?.users;
  const unidentified = alert?.unidentified_hits;
  const who =
    users != null
      ? `${users} known user(s); ${unidentified ?? "unknown"} unidentified hits`
      : "unknown; check PostHog counts";
  const count = alert?.count ?? "multiple";
  return {
    whatWrongOrWanted: plainProblem(alert?.message),
    whoItAffects: who,
    recommendedCourseAndWhy: `Investigate and fix the root cause. Why: ${count} production hit(s).`,
    whatValentinMustDecide: "nothing; a runner will investigate",
    howToUndo: "close or move to Done when fixed",
  };
}

export function plainLanguageIncidentTitle(alert: IncidentAlert): string {
  if (typeof alert?.incident_title === "string" && alert.incident_title.trim()) {
    return alert.incident_title.trim().slice(0, 99);
  }
  const page = plainPageName(alert?.url);
  const problem = plainProblem(alert?.message);
  const where = page === "the app" ? "" : ` on ${page}`;
  return `${problem}${where}`.slice(0, 99);
}

export const INTERNAL_AGENT_TICKET_BOARDS: ReadonlySet<number> = new Set([15, 4060]);

export function isInternalAgentTicketBoard(projectId: unknown): boolean {
  return typeof projectId === "number" && INTERNAL_AGENT_TICKET_BOARDS.has(projectId);
}
