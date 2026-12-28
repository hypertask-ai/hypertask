import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { renderPlainLanguageTicketDescription } from "../../src/lib/tickets/plainLanguageTicket.ts";
import { api, MONITORING_BOARD } from "./posthog-error-monitor.mjs";

const POSTHOG_QUERY = "https://eu.posthog.com/api/projects/236160/query/";
const BUGS_SECTION = 4389;
const ROW_LIMIT = 1000;
export const WINDOW_MINUTES = 30;

const ATTEMPTS_PER_GENERATION = 3;
const MIN_FAILURES = {
  ai_chat_turn: { withoutSuccess: 2, withSuccess: 3 },
  $ai_generation: { withoutSuccess: ATTEMPTS_PER_GENERATION + 1, withSuccess: ATTEMPTS_PER_GENERATION + 1 },
};
const FUNDING = [
  [/^byok:/, "the client's own key"],
  [/^platform:/, "Hypertask direct provider credit"],
  [/gateway/, "the AI gateway"],
];

export const HEALTH_QUERY = `
SELECT event,
  coalesce(toString(properties.ht_team_id), '') AS team,
  if(team = '', coalesce(toString(properties.ht_user_id), ''), '') AS user,
  coalesce(toString(properties.$ai_provider), '') AS provider,
  coalesce(toString(properties.$ai_model), '') AS model,
  countIf(properties.ht_outcome = 'failed') AS failed,
  countIf(properties.ht_outcome = 'ok') AS succeeded,
  groupUniqArrayIf(coalesce(toString(properties.ht_error_class), ''), properties.ht_outcome = 'failed') AS classes,
  groupUniqArrayIf(coalesce(toString(properties.ht_provider_status), ''), properties.ht_outcome = 'failed') AS statuses,
  groupUniqArrayIf(coalesce(toString(properties.ht_provider_error_reason), ''), properties.ht_outcome = 'failed') AS reasons,
  countIf(properties.ht_outcome = 'failed' AND toString(properties.ht_provider_status) = '400' AND properties.ht_provider_error_type = 'invalid_request_error') AS rejected
FROM events
WHERE timestamp >= now() - INTERVAL ${WINDOW_MINUTES} MINUTE
  AND properties.ht_environment = 'production'
  AND (event = 'ai_chat_turn'
    OR (event = '$ai_generation' AND coalesce(properties.ht_feature, '') NOT IN ('chat', 'model-canary')))
GROUP BY event, team, user, provider, model
HAVING failed > 0
ORDER BY failed DESC
LIMIT ${ROW_LIMIT}`;

const safe = (value) => String(value ?? "").replace(/[^A-Za-z0-9._:/-]/g, "").slice(0, 80) || "unknown";
const count = (value) => {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("PostHog AI health counts are invalid");
  return value;
};

const SAFE_LABEL = /^[a-z0-9_]{1,40}$/;

function parseRow(row) {
  if (!Array.isArray(row) || row.length !== 11 || !Object.hasOwn(MIN_FAILURES, row[0]) || !row.slice(7, 10).every(Array.isArray)) {
    throw new Error("PostHog AI health row is malformed");
  }
  const [event, team, user, provider, model, failed, succeeded, classes, statuses, reasons, rejected] = row;
  return {
    event,
    client: team ? `team ${safe(team)}` : `user ${safe(user)}`,
    provider: safe(provider),
    model: safe(model),
    failed: count(failed),
    succeeded: count(succeeded),
    classes: classes.filter((name) => SAFE_LABEL.test(name)),
    statuses: statuses.filter((status) => /^[1-5]\d{2}$/.test(status)),
    reasons: reasons.filter((name) => SAFE_LABEL.test(name)),
    rejected: count(rejected),
  };
}

function isBroken({ event, failed, succeeded, rejected }) {
  if (event === "ai_chat_turn" && rejected >= 1) return true;
  const minimum = MIN_FAILURES[event];
  if (succeeded === 0) return failed >= minimum.withoutSuccess;
  if (event === "$ai_generation") {
    const unrecovered = Math.max(0, failed - succeeded * (ATTEMPTS_PER_GENERATION - 1));
    return unrecovered >= minimum.withSuccess && unrecovered / (unrecovered + succeeded) >= 0.5;
  }
  return failed >= minimum.withSuccess && failed / (failed + succeeded) >= 0.5;
}

export function findOutages(rows) {
  const outages = new Map();
  for (const row of rows.map(parseRow).filter(isBroken)) {
    const title = `[BUGFIX] Client AI is failing: ${row.provider} ${row.model} (${row.client})`;
    const outage = outages.get(title) ?? { title, client: row.client, provider: row.provider, model: row.model, failed: 0, succeeded: 0, classes: [], statuses: [], reasons: [] };
    outage.failed += row.failed;
    outage.succeeded += row.succeeded;
    for (const field of ["classes", "statuses", "reasons"]) outage[field] = [...new Set([...outage[field], ...row[field]])].sort();
    outages.set(title, outage);
  }
  return [...outages.values()];
}

export function describeOutage({ client, provider, model, failed, succeeded, classes, statuses, reasons }) {
  const funding = FUNDING.find(([pattern]) => pattern.test(provider))?.[1] ?? "an unrecognized route";
  return renderPlainLanguageTicketDescription({
    whatWrongOrWanted: `AI requests are failing for one client: ${failed} failed and ${succeeded} succeeded in the last ${WINDOW_MINUTES} minutes.`,
    whoItAffects: `${client}, when using ${model} through ${provider}`,
    recommendedCourseAndWhy: `Check ${funding} for this client and restore a working reply. Why: the client cannot rely on AI until this is fixed.`,
    whatValentinMustDecide: "nothing",
    howToUndo: "close this ticket when the client's AI requests succeed again",
  }) + `<p>Provider: ${provider}<br>Model: ${model}<br>Funding route: ${funding}<br>Error class: ${classes.join(", ") || "not recorded"}<br>Provider status: ${statuses.join(", ") || "not recorded"}<br>Error reason: ${reasons.join(", ") || "not recorded"}</p>`;
}

export function posthogApiKey(env) {
  return env.POSTHOG_READONLY_API_KEY?.trim() || env.POSTHOG_FULL_API_KEY?.trim();
}

export async function readHealth({ fetchImpl = fetch, apiKey, wait = sleep }) {
  if (!apiKey) throw new Error("PostHog API key is missing");
  let response;
  for (const delay of [0, 1000, 2000]) {
    if (delay) await wait(delay);
    response = await fetchImpl(POSTHOG_QUERY, {
      method: "POST", signal: AbortSignal.timeout(60_000),
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query: { kind: "HogQLQuery", query: HEALTH_QUERY }, refresh: "force_blocking" }),
    });
    if (![502, 503, 504].includes(response.status)) break;
  }
  if (!response.ok) throw new Error(`PostHog AI health query returned HTTP ${response.status}`);
  const page = await response.json();
  if (!Array.isArray(page.results) || page.error || page.hasMore || page.results.length >= ROW_LIMIT) {
    throw new Error("PostHog AI health results are missing or truncated");
  }
  return page.results;
}

export async function fileOutage({ fetchImpl = fetch, token, runId, outage }) {
  const page = await api(fetchImpl, token, `/tasks?project_id=${MONITORING_BOARD}&status=Normal&search=${encodeURIComponent(outage.title)}&limit=100`);
  if (!Array.isArray(page.tasks)) throw new Error("Client AI ticket lookup returned no tasks");
  if (page.tasks.some((task) => task.title === outage.title && task.sectionIsDone !== true)) return "already open";
  await api(fetchImpl, token, "/tasks/create", {
    project_id: MONITORING_BOARD, section_id: BUGS_SECTION, title: outage.title, priority: "urgent",
    description: describeOutage(outage), content_type: "html",
  }, `client-ai-health-${runId}-${outage.client}-${outage.provider}-${outage.model}`.replace(/\s/g, "-"));
  return "created";
}

export async function runMonitor({ fetchImpl = fetch, apiKey, token, runId, fixture, wait }) {
  if (fixture) return findOutages(fixture.results).map((outage) => ({ ...outage, action: "dry run" }));
  if (!token || !/^\d+$/.test(String(runId))) throw new Error("Client AI monitor board token or run identity is missing");
  const reported = [];
  for (const outage of findOutages(await readHealth({ fetchImpl, apiKey, wait }))) {
    reported.push({ ...outage, action: await fileOutage({ fetchImpl, token, runId, outage }) });
  }
  return reported;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const flag = process.argv.indexOf("--fixture");
  const load = async () => runMonitor({
    apiKey: posthogApiKey(process.env), token: process.env.HYPERTASK_MCP_TOKEN, runId: process.env.GITHUB_RUN_ID,
    fixture: flag < 0 ? undefined : JSON.parse(readFileSync(process.argv[flag + 1], "utf8")),
  });
  load().then((reported) => {
    console.log(`Client AI health: ${reported.length} failing setup(s)`);
    for (const { provider, action, failed, succeeded } of reported) console.log(`${provider}: ${failed} failed, ${succeeded} succeeded, ticket ${action}`);
  }).catch((error) => {
    console.error(`::error::${error instanceof Error ? error.message : "Client AI health monitor failed"}`);
    process.exitCode = 1;
  });
}
