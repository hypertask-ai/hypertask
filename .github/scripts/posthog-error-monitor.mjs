import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { renderPlainLanguageTicketDescription } from "../../src/lib/tickets/plainLanguageTicket.mjs";

const APP = "https://app.hypertask.ai";
export const FAILURE_TITLE = "[INFRA] PostHog error-to-ticket monitoring failed";
export const VERCEL_FEED_WORKFLOW = "Vercel error feed";
export const VERCEL_FEED_FAILURE_TITLE = "[INFRA] Vercel error feed failed";
export const MONITORING_BOARD = 15;
export const FALLBACK_BOARD = 11514;

const POSTHOG_FAILURE = {
  label: "PostHog",
  title: FAILURE_TITLE,
  key: "posthog-monitor-failure",
  whatWrongOrWanted: "The PostHog error-to-ticket safety net failed.",
  whoItAffects: "internal only; production errors may not reach the Bugs board until this is fixed",
  recommendedCourseAndWhy:
    "Read the workflow log, restore credentials or the receiver, and rerun the monitor. Why: without it, new server errors stay invisible on the board.",
};

const VERCEL_FEED_FAILURE = {
  label: VERCEL_FEED_WORKFLOW,
  title: VERCEL_FEED_FAILURE_TITLE,
  key: "vercel-feed-failure",
  whatWrongOrWanted: "The Vercel error feed workflow failed, so the error collector gets no new Vercel errors.",
  whoItAffects: "internal only; production Vercel errors may not reach the Bugs board until this is fixed",
  recommendedCourseAndWhy:
    "Read the Vercel error feed workflow log, restore the Vercel token or snapshot step, and rerun the feed. Why: without it, new Vercel errors stay invisible on the board.",
};

export function failureIncident(workflow) {
  return workflow === VERCEL_FEED_WORKFLOW ? VERCEL_FEED_FAILURE : POSTHOG_FAILURE;
}

export class BoardReadRefusal extends Error {
  name = "BoardReadRefusal";
}

// Independent of the PostHog receiver, credentials, queries and incident parser.
export async function api(fetchImpl, token, path, body, key) {
  const response = await fetchImpl(`${APP}/api/mcp${path}`, {
    method: body ? "POST" : "GET", signal: AbortSignal.timeout(30_000),
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (response.status === 403) {
    const served = await response.json().catch(() => null);
    const reason = served?.error || served?.message;
    throw new BoardReadRefusal(`Hypertask monitoring API refused ${path.split("?")[0]} with HTTP 403${reason ? `: ${reason}` : ""}`);
  }
  if (!response.ok) throw new Error(`Hypertask monitoring API returned HTTP ${response.status}`);
  const result = await response.json();
  if (result.success === false) throw new Error("Hypertask monitoring API rejected the operation");
  return result;
}

export async function reportFailure({ fetchImpl = fetch, token = process.env.HYPERTASK_MCP_TOKEN, runUrl, workflow, runId }) {
  if (!token || !/^https:\/\/github.com\/hypertask-ai\/hypertask\/actions\/runs\/\d+$/.test(runUrl) || !/^\d+$/.test(String(runId))) {
    throw new Error("Failure reporter credentials or run identity are invalid");
  }
  const incident = failureIncident(workflow);
  let existing;
  for (const status of ["Normal", "Archive", "Deleted"]) {
    const page = await api(fetchImpl, token, `/tasks?project_id=${MONITORING_BOARD}&status=${status}&search=${encodeURIComponent(incident.title)}&limit=100`);
    if (!Array.isArray(page.tasks)) throw new Error("Failure ticket lookup returned no tasks");
    existing = page.tasks.find((task) => task.title === incident.title);
    if (existing) break;
  }
  const text =
    renderPlainLanguageTicketDescription({
      whatWrongOrWanted: incident.whatWrongOrWanted,
      whoItAffects: incident.whoItAffects,
      recommendedCourseAndWhy: incident.recommendedCourseAndWhy,
      whatValentinMustDecide: "nothing",
      howToUndo: "close this ticket when the monitor is green again",
    }) +
    `<p><a href="${runUrl}">Failed workflow run ${runId}</a></p>`;
  if (existing) {
    const projects = await api(fetchImpl, token, "/projects?limit=100");
    const sections = projects.projects?.find((item) => Number(item.id) === MONITORING_BOARD)?.sections;
    const done = sections?.find((item) => (item.section_title ?? item.title) === "Done");
    if (existing.status === "Archive" || existing.status === "Deleted" || existing.sectionIsDone === true || Number(existing.sectionId ?? existing.section_id) === Number(done?.id)) {
      const active = sections?.find((item) => (item.section_title ?? item.title) === "Backlog") || sections?.find((item) => (item.section_title ?? item.title) !== "Done");
      if (!active?.id) throw new Error(`Board ${MONITORING_BOARD} active section is unavailable`);
      await api(fetchImpl, token, "/tasks/update", { task_id: existing.id, status: "Normal", sectionId: Number(active.id) });
    }
    await api(fetchImpl, token, "/comments", { task_id: existing.id, text, content_type: "html" }, `${incident.key}-${runId}`);
  } else {
    await api(fetchImpl, token, "/tasks/create", { project_id: MONITORING_BOARD, title: incident.title, description: text, content_type: "html" }, `${incident.key}-ticket`);
  }
  console.log(`${incident.label} failure recorded for run ${runId}`);
  return { action: existing ? "updated" : "created", workflow };
}

const CANARY_TICKET_MARKER = /PostHog pipeline canary yper4-331-(\d{1,20})-(\d{1,3})/;
const ISSUE_ID_RECEIPT = /PostHog issue ID: <code>([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})<\/code>/;
const NATIVE_ALERT_RECEIPT = /posthog-alert:issue_(?:created|reopened):/;

export function earlierCanaryTickets(tasks, { runId, attempt, ticketId, doneSectionId }) {
  const currentRun = BigInt(runId);
  const currentAttempt = Number(attempt);
  return tasks.flatMap((task) => {
    const description = typeof task.description === "string" ? task.description : "";
    const marker = CANARY_TICKET_MARKER.exec(description);
    const issue = ISSUE_ID_RECEIPT.exec(description);
    if (!marker || !issue || !NATIVE_ALERT_RECEIPT.test(description)) return [];
    if (task.sectionIsDone === true || Number(task.sectionId) === Number(doneSectionId)) return [];
    if (Number(task.id) === Number(ticketId)) return [];
    if (Array.isArray(task.assignees) && task.assignees.length > 0) return [];
    const run = BigInt(marker[1]);
    const ticketAttempt = Number(marker[2]);
    if (run > currentRun || (run === currentRun && ticketAttempt >= currentAttempt)) return [];
    return [{ id: task.id, marker: marker[0], issueId: issue[1] }];
  });
}

async function allCanaryTickets({ fetchImpl, token }) {
  const tasks = [];
  for (let offset = 0; offset <= 500; offset += 100) {
    const page = await api(fetchImpl, token, `/tasks?project_id=15&status=Normal&search=${encodeURIComponent("PostHog pipeline canary")}&limit=100&offset=${offset}`);
    if (!Array.isArray(page.tasks)) throw new Error("Earlier canary lookup returned no tasks");
    tasks.push(...page.tasks);
    if (page.tasks.length < 100) break;
  }
  return tasks;
}

export async function retireEarlierCanaryTickets({ fetchImpl = fetch, token, apiKey, runId, attempt, ticketId }) {
  const projects = await api(fetchImpl, token, "/projects?limit=100");
  const done = projects.projects?.find((item) => Number(item.id) === 15)?.sections
    ?.find((item) => (item.section_title ?? item.title) === "Done");
  if (!done?.id) throw new Error("Board 15 Done section is unavailable");
  const earlier = earlierCanaryTickets(await allCanaryTickets({ fetchImpl, token }), { runId, attempt, ticketId, doneSectionId: done.id });
  if (!earlier.length) return [];
  const headers = { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" };
  const retired = [];
  for (const ticket of earlier) {
    await api(fetchImpl, token, "/tasks/update", { task_id: ticket.id, sectionId: Number(done.id) }, `posthog-canary-retire-${ticket.marker}`);
    const resolved = await fetchImpl(`https://eu.posthog.com/api/projects/236160/error_tracking/issues/${ticket.issueId}/`, {
      method: "PATCH", headers, signal: AbortSignal.timeout(30_000), body: JSON.stringify({ status: "resolved" }),
    });
    if (!resolved.ok || (await resolved.json()).status !== "resolved") throw new Error(`Earlier canary issue ${ticket.issueId} resolution failed`);
    retired.push(ticket.marker);
  }
  return retired;
}

export async function findCanaryIssue({ fetchImpl = fetch, apiKey, marker, deadline, now = Date.now }) {
  const endpoint = "https://eu.posthog.com/api/projects/236160/error_tracking/issues/";
  let next = `${endpoint}?limit=100`;
  const seen = new Set();
  const matches = new Set();
  while (next) {
    const url = new URL(next, endpoint);
    if (url.origin !== new URL(endpoint).origin || url.pathname !== new URL(endpoint).pathname || url.username || url.password || seen.has(url.href) || seen.size >= 20) throw new Error("Canary REST issue pagination is invalid or incomplete");
    if (now() >= deadline) throw new Error("Canary issue lookup exceeded fifteen minutes");
    seen.add(url.href);
    const response = await fetchImpl(url.href, {
      method: "GET", headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(Math.min(30_000, deadline - now())),
    });
    if (!response.ok) throw new Error(`Canary PostHog lookup returned HTTP ${response.status}`);
    const page = await response.json();
    if (!Array.isArray(page.results) || !Object.hasOwn(page, "next") || (page.next != null && typeof page.next !== "string")) throw new Error("Canary REST issue lookup is incomplete");
    for (const issue of page.results) {
      if (typeof issue.description !== "string" || !issue.description.includes(marker)) continue;
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(issue.id)) throw new Error("Canary fallback issue ID is invalid");
      matches.add(issue.id);
      if (matches.size > 1) throw new Error("Canary fallback issue lookup is ambiguous");
    }
    next = page.next || "";
  }
  return [...matches][0];
}

export async function runCanary({ fetchImpl = fetch, token = process.env.HYPERTASK_MCP_TOKEN, testToken = process.env.POSTHOG_ERROR_TEST_TOKEN, apiKey = process.env.POSTHOG_FULL_API_KEY, runId = process.env.GITHUB_RUN_ID, attempt = process.env.GITHUB_RUN_ATTEMPT || "1", now = Date.now, wait = setTimeout, timeoutMs = 15 * 60 * 1000 } = {}) {
  if (!token || !testToken || !apiKey || !/^\d{1,20}$/.test(String(runId)) || !/^\d{1,3}$/.test(String(attempt))) {
    throw new Error("Nightly canary credentials or run identity are missing");
  }
  const marker = `yper4-331-${runId}-${attempt}`;
  const deadline = now() + timeoutMs;
  const triggered = await fetchImpl(`${APP}/api/integrations/posthog/error-test`, {
    method: "POST", signal: AbortSignal.timeout(30_000),
    headers: { "x-error-test-token": testToken, "x-posthog-canary": marker },
  });
  if (triggered.status !== 500) throw new Error(`Production error-test returned HTTP ${triggered.status}, expected 500`);
  let fallbackIssueId;
  let fallbackRefusal;
  while (now() < deadline) {
    const page = await api(fetchImpl, token, `/tasks?project_id=15&status=Normal&search=${marker}&limit=100`);
    if (!Array.isArray(page.tasks)) throw new Error("Nightly canary lookup returned no tasks");
    // A legacy error reporter's ticket is not proof of PostHog issue ingestion.
    let ticket = page.tasks.find((task) => task.description?.includes(marker) && task.description.includes("PostHog issue ID: <code>") && /posthog-alert:issue_(?:created|reopened):/.test(task.description));
    let boardId = 15;
    let delivery = "github";
    if (!ticket && !fallbackRefusal) {
      if (!fallbackIssueId) {
        fallbackIssueId = await findCanaryIssue({ fetchImpl, apiKey, marker, deadline, now });
      }
      if (fallbackIssueId) {
        let fallback;
        try {
          fallback = await api(fetchImpl, token, `/tasks?project_id=${FALLBACK_BOARD}&status=Normal&search=${fallbackIssueId}&limit=100`);
        } catch (error) {
          if (!(error instanceof BoardReadRefusal)) throw error;
          fallbackRefusal = error.message;
          console.warn(`Fallback board ${FALLBACK_BOARD} is unavailable to this credential, so the canary waits only on the native board 15 ticket: ${error.message}`);
        }
        if (fallback) {
          if (!Array.isArray(fallback.tasks)) throw new Error("Canary fallback lookup returned no tasks");
          const receipt = new RegExp(`<p>posthog-dispatch-fallback:issue:${fallbackIssueId}:[0-9a-f-]{36}<\\/p>`);
          ticket = fallback.tasks.find((task) => receipt.test(task.description ?? ""));
          boardId = FALLBACK_BOARD;
          delivery = "fallback";
        }
      }
    }
    if (ticket) {
      const issueId = delivery === "fallback" ? fallbackIssueId : /PostHog issue ID: <code>([0-9a-f-]{36})<\/code>/.exec(ticket.description)?.[1];
      if (!issueId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(issueId)) throw new Error("Canary ticket has no valid PostHog issue ID");
      const issueUrl = `https://eu.posthog.com/api/projects/236160/error_tracking/issues/${issueId}/`;
      const headers = { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" };
      const found = await fetchImpl(issueUrl, { headers, signal: AbortSignal.timeout(30_000) });
      if (!found.ok) throw new Error(`Canary PostHog lookup returned HTTP ${found.status}`);
      const issue = await found.json();
      if (issue.id !== issueId || !issue.description?.includes(marker)) throw new Error("PostHog issue does not match the nightly canary");
      if (now() >= deadline) throw new Error("Canary alert ticket arrived after fifteen minutes");
      const projects = await api(fetchImpl, token, "/projects?limit=100");
      const project = projects.projects?.find((item) => Number(item.id) === boardId);
      const done = project?.sections?.find((item) => (item.section_title ?? item.title) === "Done");
      if (!done?.id) throw new Error(`Board ${boardId} Done section is unavailable`);
      let retired = [];
      try {
        retired = await retireEarlierCanaryTickets({ fetchImpl, token, apiKey, runId, attempt, ticketId: ticket.id });
      } catch (error) {
        console.log(`::warning::Earlier canary tickets were not retired: ${error instanceof Error ? error.message : "unknown error"}`);
      }
      await api(fetchImpl, token, "/tasks/update", { task_id: ticket.id, sectionId: Number(done.id) }, `posthog-canary-close-${marker}`);
      const resolved = await fetchImpl(issueUrl, {
        method: "PATCH", headers, signal: AbortSignal.timeout(30_000), body: JSON.stringify({ status: "resolved" }),
      });
      if (!resolved.ok || (await resolved.json()).status !== "resolved") throw new Error("Canary PostHog issue resolution failed");
      console.log(`Nightly PostHog canary passed and closed its ticket (${delivery}): ${marker}`);
      if (retired.length) console.log(`Nightly PostHog canary retired ${retired.length} earlier canary ticket(s): ${retired.join(", ")}`);
      return { action: "verified", ticketId: ticket.id, marker, boardId, delivery, retired };
    }
    await wait(Math.min(30_000, Math.max(0, deadline - now())));
  }
  const fallbackNote = fallbackRefusal ? `; the ${FALLBACK_BOARD} fallback board was refused: ${fallbackRefusal}` : "";
  throw new Error(`No matching board 15 PostHog ticket within 15 minutes: ${marker}${fallbackNote}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const event = process.env.POSTHOG_FAILED_RUN ? JSON.parse(process.env.POSTHOG_FAILED_RUN) : null;
  const work = event ? reportFailure({ runId: event.id, runUrl: event.html_url, workflow: event.name }) : runCanary();
  work.catch((error) => {
    console.error(`::error::${error instanceof Error ? error.message : "PostHog monitoring failed"}`);
    process.exitCode = 1;
  });
}
