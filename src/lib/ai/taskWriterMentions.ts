import type { AgentId, UserId } from "@/lib/ids";
import type { AgentMentionItem, HeadingMentionItem, MentionItem } from "@/models/model";
import { escapeHtml } from "@/utils/htmlEscape";

export type ComposeTaskMention =
  | { kind: "person"; userId: UserId; displayName: string }
  | { kind: "agent"; agentId: AgentId; displayName: string };

export interface AnchoredComposeMention {
  start: number;
  end: number;
  mention: ComposeTaskMention;
}

export interface TaskWriterMentionToken {
  token: string;
  mention: ComposeTaskMention;
  html: string;
}

export interface TaskWriterMentionExtraction {
  text: string;
  tokens: TaskWriterMentionToken[];
  activeMentions: ComposeTaskMention[];
  legend: string;
}

const MENTION_TOKEN_RE = /\[\[HT_MENTION_\d+\]\]/g;
const MENTION_TOKEN_NUMBER_RE = /\[\[HT_MENTION_(\d+)\]\]/g;
const MENTION_SPAN_RE = /<span\b[^>]*\bdata-type=["']mention["'][^>]*>[\s\S]*?<\/span>/gi;
const TAG_SPLIT_RE = /(<[^>]*>)/;
const TEXT_BOUNDARY = "(^|[^\\w])";
const TEXT_END = "(?=$|[^A-Za-z0-9_])";
const MAX_QUERY_LENGTH = 48;
const QUERY_RE = /(?:^|[\s(])@([^@\n]*)$/;
const COMPOSE_HEADINGS = ["peopleHeading", "agentHeading"] as const;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function composeTaskMentionKey(mention: ComposeTaskMention): string {
  return mention.kind === "person" ? `person:${mention.userId}` : `agent:${mention.agentId}`;
}

function mentionLabel(mention: ComposeTaskMention): string {
  return mention.kind === "person" ? `name-${mention.userId}` : `agent-${mention.agentId}`;
}

export function mentionSpanHtml(mention: ComposeTaskMention): string {
  const label = escapeHtml(mentionLabel(mention));
  const name = escapeHtml(mention.displayName);
  return `<span data-type="mention" class="mention" data-id="${name}" data-label="${label}" uniqueindex="" projectid="">${name}</span>`;
}

function anchoredText(anchor: AnchoredComposeMention): string {
  return `@${anchor.mention.displayName}`;
}

export function anchorHoldsText(text: string, anchor: AnchoredComposeMention): boolean {
  return text.slice(anchor.start, anchor.end) === anchoredText(anchor);
}

export function isAnchoredMention(
  entry: ComposeTaskMention | AnchoredComposeMention,
): entry is AnchoredComposeMention {
  return typeof (entry as AnchoredComposeMention).start === "number"
    && typeof (entry as AnchoredComposeMention).end === "number";
}

export function detectMentionQuery(
  value: string,
  caret: number,
  anchors: readonly AnchoredComposeMention[] = [],
): { tokenStart: number; query: string } | null {
  const upto = value.slice(0, Math.max(0, Math.min(caret, value.length)));
  const match = QUERY_RE.exec(upto);
  if (!match) return null;
  const query = match[1];
  if (/^\s/.test(query) || query.length > MAX_QUERY_LENGTH) return null;
  const tokenStart = upto.length - query.length - 1;
  const completed = anchors.some((anchor) => anchor.start === tokenStart && caret > anchor.end);
  return completed ? null : { tokenStart, query };
}

export function syncAnchoredMentions(
  previousText: string,
  nextText: string,
  anchors: readonly AnchoredComposeMention[],
): AnchoredComposeMention[] {
  if (previousText === nextText) {
    return anchors.filter((anchor) => anchorHoldsText(nextText, anchor)).map((anchor) => ({ ...anchor }));
  }
  const limit = Math.min(previousText.length, nextText.length);
  let prefix = 0;
  while (prefix < limit && previousText[prefix] === nextText[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < limit - prefix
    && previousText[previousText.length - 1 - suffix] === nextText[nextText.length - 1 - suffix]) suffix += 1;
  const editEnd = previousText.length - suffix;
  const delta = nextText.length - previousText.length;
  const synced: AnchoredComposeMention[] = [];
  for (const anchor of anchors) {
    if (anchor.end <= prefix) synced.push({ ...anchor });
    else if (anchor.start >= editEnd) {
      synced.push({ start: anchor.start + delta, end: anchor.end + delta, mention: anchor.mention });
    }
  }
  return synced.filter((anchor) => anchorHoldsText(nextText, anchor));
}

export function placeMentionAnchor(
  anchors: readonly AnchoredComposeMention[],
  anchor: AnchoredComposeMention,
): AnchoredComposeMention[] {
  return [
    ...anchors.filter((existing) => !(existing.start < anchor.end && existing.end > anchor.start)),
    anchor,
  ];
}

export function insertMentionText(
  value: string,
  tokenStart: number,
  caret: number,
  displayName: string,
): { nextValue: string; nextCaret: number } {
  const start = Math.max(0, Math.min(tokenStart, value.length));
  const end = Math.max(start, Math.min(caret, value.length));
  const inserted = `@${displayName} `;
  return {
    nextValue: value.slice(0, start) + inserted + value.slice(end),
    nextCaret: start + inserted.length,
  };
}

function isUserId(id: unknown): id is UserId {
  return typeof id === "number" && Number.isInteger(id) && id > 0;
}

function isAgentId(id: unknown): id is AgentId {
  return typeof id === "string" && id.trim().length > 0;
}

function personIdOf(item: MentionItem): UserId | null {
  if (item.type !== "name") return null;
  const id: unknown = item.id;
  return isUserId(id) ? id : null;
}

function agentIdOf(item: MentionItem): AgentId | null {
  if (item.type !== "agent") return null;
  const id: unknown = item.id;
  return isAgentId(id) ? id : null;
}

function headingRow(
  items: MentionItem[],
  type: (typeof COMPOSE_HEADINGS)[number],
  fallback: string,
  count: number,
): HeadingMentionItem {
  const existing = items.find((item) => item.type === type);
  return { type, name: existing?.name?.trim() || fallback, count };
}

export function filterComposeMentionItems(items: MentionItem[], hyperAiId?: number): MentionItem[] {
  const people: MentionItem[] = [];
  const agents: AgentMentionItem[] = [];
  for (const item of items) {
    const person = personIdOf(item);
    if (person !== null) {
      if (hyperAiId === undefined || person !== hyperAiId) people.push(item);
      continue;
    }
    if (item.type === "agent" && agentIdOf(item) !== null && item.name?.trim()) agents.push(item);
  }
  const rows: MentionItem[] = [];
  if (people.length) {
    rows.push(headingRow(items, "peopleHeading", "People", people.length), ...people);
  }
  if (agents.length) {
    rows.push(headingRow(items, "agentHeading", "Agents", agents.length), ...agents);
  }
  return rows;
}

export function toComposeTaskMention(item: MentionItem): ComposeTaskMention | null {
  const displayName = item.name?.trim() ?? "";
  if (!displayName) return null;
  const userId = personIdOf(item);
  if (userId !== null) return { kind: "person", userId, displayName };
  const agentId = agentIdOf(item);
  if (agentId !== null) return { kind: "agent", agentId, displayName };
  return null;
}

function transformVisibleText(html: string, transform: (segment: string) => string): string {
  const spans: string[] = [];
  const masked = html.replace(MENTION_SPAN_RE, (span) => {
    spans.push(span);
    return `\u0000${spans.length - 1}\u0001`;
  });
  return masked
    .split(TAG_SPLIT_RE)
    .map((part, index) => (index % 2 === 1 ? part : transform(part)))
    .join("")
    .replace(/\u0000(\d+)\u0001/g, (_placeholder, index: string) => spans[Number(index)]);
}

function mentionNamePattern(displayName: string): RegExp {
  return new RegExp(`${TEXT_BOUNDARY}@${escapeRegExp(displayName)}${TEXT_END}`, "gi");
}

function orderedAnchors(text: string, anchors: readonly AnchoredComposeMention[]): AnchoredComposeMention[] {
  const ordered: AnchoredComposeMention[] = [];
  let cursor = 0;
  for (const anchor of anchors.filter((item) => anchorHoldsText(text, item)).sort((left, right) => left.start - right.start)) {
    if (anchor.start < cursor) continue;
    ordered.push(anchor);
    cursor = anchor.end;
  }
  return ordered;
}

function mentionLegend(tokens: TaskWriterMentionToken[]): string {
  if (!tokens.length) return "";
  return [
    "<MENTION_PLACEHOLDERS>",
    "The note mentions these people and agents. Their names were replaced by tokens. Put each token exactly as written, at least once, in the HTML description where that person or agent belongs:",
    ...tokens.map(({ token, mention }) => `- ${token} = @${mention.displayName} (${mention.kind})`),
    'Never put a token in the <h1 id="ai-generated-task-title"> title. Never invent a token. The application restores the real mention HTML after your response.',
    "</MENTION_PLACEHOLDERS>",
  ].join("\n");
}

export function extractTaskWriterMentions(
  text: string,
  mentions: readonly (ComposeTaskMention | AnchoredComposeMention)[],
): TaskWriterMentionExtraction {
  const anchors = mentions.filter(isAnchoredMention);
  const byName = new Map<string, ComposeTaskMention[]>();
  for (const mention of anchors.length ? [] : (mentions as readonly ComposeTaskMention[])) {
    const displayName = mention.displayName.trim();
    if (!displayName) continue;
    const name = displayName.toLowerCase();
    const group = byName.get(name);
    if (group) group.push(mention);
    else byName.set(name, [mention]);
  }
  const anchored = orderedAnchors(text, anchors);
  if (!byName.size && !anchored.length) return { text, tokens: [], activeMentions: [], legend: "" };

  const reserved = new Set<number>();
  for (const match of text.matchAll(MENTION_TOKEN_NUMBER_RE)) reserved.add(Number(match[1]));
  let nextIndex = 1;
  const tokenByKey = new Map<string, string>();
  const tokens: TaskWriterMentionToken[] = [];
  const tokenFor = (mention: ComposeTaskMention): string => {
    const key = composeTaskMentionKey(mention);
    const known = tokenByKey.get(key);
    if (known) return known;
    while (reserved.has(nextIndex)) nextIndex += 1;
    const token = `[[HT_MENTION_${nextIndex}]]`;
    reserved.add(nextIndex);
    nextIndex += 1;
    tokenByKey.set(key, token);
    tokens.push({ token, mention, html: mentionSpanHtml(mention) });
    return token;
  };

  let output = text;
  const replacements = anchored.map((anchor) => ({ start: anchor.start, end: anchor.end, token: tokenFor(anchor.mention) }));
  for (const replacement of replacements.reverse()) {
    output = `${output.slice(0, replacement.start)}${replacement.token}${output.slice(replacement.end)}`;
  }
  const namesLongestFirst = [...byName.keys()].sort((left, right) => right.length - left.length);
  for (const name of namesLongestFirst) {
    const group = byName.get(name) ?? [];
    if (!group.length) continue;
    const pattern = mentionNamePattern(group[0].displayName);
    let occurrence = 0;
    output = output.replace(pattern, (_whole, prefix: string) => {
      const mention = group[Math.min(occurrence, group.length - 1)];
      occurrence += 1;
      return `${prefix}${tokenFor(mention)}`;
    });
  }

  return {
    text: output,
    tokens,
    activeMentions: tokens.map((item) => item.mention),
    legend: mentionLegend(tokens),
  };
}

export function restoreTaskWriterMentions(html: string, tokens: TaskWriterMentionToken[]): string {
  if (!html || !tokens.length) return html;
  const byToken = new Map(tokens.map((item) => [item.token, item]));
  const restored = new Set<string>();
  let output = transformVisibleText(html, (segment) =>
    segment.replace(MENTION_TOKEN_RE, (token) => {
      const item = byToken.get(token);
      if (!item) return token;
      restored.add(token);
      return item.html;
    }));
  const nameCounts = new Map<string, number>();
  for (const item of tokens) {
    const name = item.mention.displayName.trim().toLowerCase();
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  }
  for (const item of [...tokens].sort((left, right) => right.mention.displayName.length - left.mention.displayName.length)) {
    if (restored.has(item.token)) continue;
    if ((nameCounts.get(item.mention.displayName.trim().toLowerCase()) ?? 0) > 1) continue;
    const pattern = mentionNamePattern(item.mention.displayName);
    output = transformVisibleText(output, (segment) =>
      segment.replace(pattern, (_whole, prefix: string) => `${prefix}${item.html}`));
  }
  return transformVisibleText(output, (segment) => segment.replace(MENTION_TOKEN_RE, ""));
}

export function stripTaskWriterMentionTokens(title: string, tokens: TaskWriterMentionToken[]): string {
  if (!tokens.length) return title;
  const byToken = new Map(tokens.map((item) => [item.token, item.mention.displayName]));
  let removed = false;
  const stripped = title.replace(MENTION_TOKEN_RE, (token, offset: number, whole: string) => {
    const displayName = byToken.get(token);
    if (!displayName) {
      removed = true;
      return "";
    }
    return whole.slice(0, offset).endsWith("@") ? displayName : `@${displayName}`;
  });
  return removed ? stripped.replace(/\s{2,}/g, " ").trim() : stripped;
}

export function resolveTaskWriterTitle(
  title: string,
  tokens: TaskWriterMentionToken[],
  noteText: string,
): string {
  if (!tokens.length) return title;
  return stripTaskWriterMentionTokens(title, tokens) || noteText.trim();
}
