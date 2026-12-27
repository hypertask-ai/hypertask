
const PAGE_RULES: [RegExp, string][] = [
  [/^\/(onboarding|interactive-onboarding)(\/|$)/, "onboarding"],
  [/^\/api\/mcp(\/|$)/, "the agent and CLI API"],
  [/^\/api(\/|$)/, "the app's background API"],
  [/^\/detail(\/|$)/, "a ticket page"],
  [/^\/(login|sign-?in)(\/|$)/, "the login page"],
  [/^\/(signup|sign-?up|register)(\/|$)/, "the signup page"],
  [/^\/settings(\/|$)/, "the settings page"],
  [/^\/inbox(\/|$)/, "the inbox"],
  [/^\/(my-tasks|mytasks)(\/|$)/, "My Tasks"],
  [/^\/(agents?|chat)(\/|$)/, "the agents and chat area"],
  [/^\/pages?(\/|$)/, "a page in the pages area"],
  [/^\/(project|projects|board|boards)(\/|-|$)/, "a board"],
  [/^\/admin(\/|$)/, "the admin area"],
];

export function plainPageName(urlOrPath: unknown): string {
  if (typeof urlOrPath !== "string" || !urlOrPath.trim()) return "the app";
  let path = urlOrPath.trim();
  try {
    path = new URL(path, "https://app.invalid").pathname;
  } catch (error) {
    console.warn("[plainIncident] Could not parse the page address", error instanceof Error ? error.name : "unknown");
  }
  for (const [pattern, name] of PAGE_RULES) {
    if (pattern.test(path)) return name;
  }
  return "the app";
}

const PROBLEM_RULES: [RegExp, string][] = [
  [/\bP2024\b|connection pool|too many (?:database )?(?:connections|clients)|remaining connection slots/i, "the database had no free connections"],
  [/\bP10(?:01|02|17)\b|can't reach database server|server has closed the connection/i, "the server could not reach the database"],
  [/timed? ?out|ETIMEDOUT/i, "a request took too long"],
  [/fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND/i, "the server could not reach another service"],
  [/unauthori[sz]ed|\b401\b/i, "a request was refused as not signed in"],
  [/forbidden|\b403\b/i, "a request was refused for missing access"],
  [/\bP2002\b|unique constraint/i, "a save clashed with a record that already exists"],
  [/\bP2003\b|foreign key constraint/i, "a save pointed to a record that no longer exists"],
  [/\bP2025\b|record to (?:update|delete) (?:does not exist|not found)|no record was found|required but not found/i, "a record it needed was not found"],
  [/Prisma\w*Error|\bP[12]\d{3}\b/, "a database request failed"],
  [/ChunkLoadError|loading (?:css )?chunk \S+ failed|dynamically imported module|importing a module script failed/i, "part of the page failed to download"],
  [/hydrat|did not match\. server|text content does not match|Minified React error #(?:418|423|425)\b/i, "the page did not match what the server sent"],
  [/Minified React error|too many re-renders|maximum update depth|objects are not valid as a react child|element type is invalid/i, "part of the page crashed while drawing"],
  [/cannot (?:read|set) propert(?:y|ies) of (?:undefined|null)|cannot destructure|(?:undefined|null) is not an object|is not iterable/i, "the code read data that was missing"],
  [/is not a function|is not defined\b/i, "the code called something that does not exist"],
  [/\b429\b|too many requests|rate.?limit/i, "a service refused because of too many requests"],
  [/\b50[234]\b|bad gateway|service unavailable/i, "another service was down or overloaded"],
  [/PayloadTooLarge|entity too large|body exceeded|\b413\b/i, "a request was too large"],
  [/is not valid JSON|JSON at position|end of JSON input|unexpected token[^\n]*JSON|JSON\.parse/i, "some data arrived in a broken format"],
  [/\b(?:env(?:ironment)? var(?:iable)?s?|process\.env)\b|missing (?:required )?(?:config|configuration|setting|secret|api key)|\bnot configured\b/i, "a server setting is missing"],
  [/\bredis\b|upstash|WRONGTYPE/i, "the cache service failed"],
  [/\bstripe\b|card was declined|card_declined|no such (?:customer|subscription|price|invoice)/i, "a Stripe billing step failed"],
  [/\b(?:openai|anthropic|claude|gemini|deepseek|mistral)\b|\bAI_\w*Error\b|overloaded_error|insufficient_quota|context (?:length|window)|no output generated/i, "an AI model request failed"],
];

const GENERIC_WORDS = new Set(["error", "errors", "exception", "failed", "failure", "unknown", "uncaught", "unhandled"]);
const TRAILING_FILLER = new Set(["a", "an", "the", "of", "on", "in", "to", "for", "with", "at", "and", "or", "by", "from", "because", "when", "while", "that", "which", "as", "is", "was"]);
const PHRASE_LIMIT = 50;
const FALLBACK = "an unexpected error";

function prismaInvocation(text: string): string | null {
  const prisma = /prisma\.(\w+)\.(\w+)\(\)`?\s+invocation/i.exec(text);
  if (!prisma) return null;
  const model = prisma[1].replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  const op = prisma[2].toLowerCase();
  if (/^(create|upsert)/.test(op)) return `saving a ${model} failed`;
  if (/^update/.test(op)) return `updating a ${model} failed`;
  if (/^delete/.test(op)) return `deleting a ${model} failed`;
  return `looking up a ${model} failed`;
}

function stripStackFrame(line: string): string {
  const normalized = line.replace(/\s+/g, " ").trim();
  const marker = normalized.indexOf(" at ");
  if (marker === -1) return normalized;
  const after = normalized.slice(marker + 4);
  return /^\S+\s?\(/.test(after) ? normalized.slice(0, marker) : normalized;
}

function messageWords(text: string): string[] {
  let line = stripStackFrame(text.split(/\r?\n/, 1)[0].slice(0, 500));
  for (let previous = ""; previous !== line; ) {
    previous = line;
    line = line.trimStart().replace(/^(?:\[[^\]]*\]|(?:Uncaught )?\w*(?:Error|Exception):) */i, "");
  }
  return line
    .replace(/\bBearer\s+\S+/gi, " ")
    .replace(/\b[a-z][\w+.-]*:\/\/\S+/gi, " ")
    .replace(/\S+@\S+/g, " ")
    .replace(/(?<![A-Za-z])(["'`])[^"'`]*\1/g, " ")
    .replace(/\S*[/\\=]\S*/g, " ")
    .replace(/\S*\d\S*/g, " ")
    .match(/[A-Za-z][A-Za-z'-]*/g)
    ?.filter((word) => word.length <= 24) ?? [];
}

function phraseFromMessage(text: string): string {
  const kept: string[] = [];
  for (const word of messageWords(text)) {
    if ([...kept, word].join(" ").length > PHRASE_LIMIT) break;
    kept.push(word);
  }
  while (kept.length && TRAILING_FILLER.has(kept[kept.length - 1].toLowerCase())) kept.pop();
  const meaningful = kept.filter((word) => {
    const lower = word.toLowerCase();
    return word.length > 1 && !GENERIC_WORDS.has(lower) && !TRAILING_FILLER.has(lower);
  });
  if (meaningful.length < 2) return FALLBACK;
  const [first, ...rest] = kept;
  const lead = first === first.toUpperCase() ? first : first[0].toLowerCase() + first.slice(1);
  return [lead, ...rest].join(" ");
}

export function plainProblem(message: unknown): string {
  const text = typeof message === "string" ? message : "";
  const invocation = prismaInvocation(text);
  if (invocation) return invocation;
  const rule = PROBLEM_RULES.find(([pattern]) => pattern.test(text));
  if (rule) return rule[1];
  return phraseFromMessage(text);
}

function isBrowserSource(source: unknown): boolean {
  return source === "client" || source === "browser";
}

export function plainTitle({ kind = "error", url, message, source }: { kind?: string; url?: unknown; message?: unknown; source?: unknown }): string {
  const page = plainPageName(url);
  const noun = isBrowserSource(source) ? "Browser error" : "Server error";
  const lead = kind === "spike" ? `${noun} spike` : noun;
  const where = page === "the app" ? "" : ` on ${page}`;
  return `${lead}${where}: ${plainProblem(message)}`.slice(0, 99);
}

export function plainSummary({ url, message, source }: { url?: unknown; message?: unknown; source?: unknown }): string {
  const where = isBrowserSource(source) ? "in the browser" : "on the server";
  return (
    `Something failed ${where} (${plainProblem(message)}). Someone was using ` +
    `${plainPageName(url)} at the time. They may have seen an error or a partial page.`
  );
}
