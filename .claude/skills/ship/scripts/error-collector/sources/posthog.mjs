import { key, query } from '../io.mjs';

export const name = 'posthog';

const STATIC_ROUTE_SEGMENTS = new Set([
  'account', 'admin', 'agent', 'agents', 'api', 'archive', 'auth',
  'automations', 'billing', 'board', 'boards', 'calendar', 'chat',
  'create', 'detail', 'docs', 'edit', 'flags', 'help', 'home',
  'inbox', 'integrations', 'invite', 'kanban', 'list', 'login',
  'members', 'my-tasks', 'new', 'notifications', 'onboarding',
  'pricing', 'profile', 'project', 'projects', 'reports',
  'reset-password', 'search', 'security', 'settings', 'share',
  'signup', 'skills', 'table', 'task', 'tasks', 'team', 'teams',
  'time', 'trash', 'verify', 'wiki', 'workspace',
  'stripe', 'webhook', 'webhooks', 'checkout', 'portal', 'seats', 'subscription',
]);
const PRODUCTION = "(properties.ht_environment = 'production' OR (properties.ht_environment IS NULL AND properties.$current_url LIKE 'https://app.hypertask.ai/%'))";
const TEAMS = "uniqExactIf(toString(properties.ht_team_id), properties.ht_team_id IS NOT NULL AND properties.ht_team_id != '')";
const SAFE_SESSION = /^[A-Za-z0-9_-]{1,128}$/;

function maskRoute(path) {
  return String(path ?? '').split(/[?#]/, 1)[0].split('/').map(segment =>
    !segment || STATIC_ROUTE_SEGMENTS.has(segment.toLowerCase()) ? segment.toLowerCase() : ':id',
  ).join('/').slice(0, 120) || '/';
}

function pathOf(url) {
  try { return new URL(String(url ?? ''), 'https://app.hypertask.ai').pathname; } catch { return ''; }
}

function iso(value) {
  const text = String(value);
  return new Date(text.endsWith('Z') || /[+-]\d\d:\d\d$/.test(text) ? text : `${text.replace(' ', 'T')}Z`).toISOString();
}

function rows(data, limit = 10000) {
  if (data.error || data.hasMore || !Array.isArray(data.results) || data.results.length >= limit) throw new Error('PostHog query incomplete');
  return data.results;
}

function firstException(exceptions) {
  try {
    const list = typeof exceptions === 'string' ? JSON.parse(exceptions) : exceptions;
    return list?.[0]?.value;
  } catch {
    return undefined;
  }
}

export function parseExceptions(data, project) {
  return rows(data, 10000).map(row => {
    const [, count, , last, , source = '', exceptions, route, users = 0, breadcrumbs = '', guestSessionId = '', teams = 0] = row;
    const server = source === 'server';
    const replay = !server && /^\d+$/.test(String(project ?? '')) && SAFE_SESSION.test(String(guestSessionId ?? '')) ? `https://eu.posthog.com/project/${project}/replay/${guestSessionId}` : '';
    const crumbs = String(breadcrumbs ?? '').replace(/\s+/g, ' ').trim().slice(0, 450);
    const stack = [
      Number(users) > 0 && `Users affected: ${Number(users)}`,
      Number(teams) > 0 && `Teams affected: ${Number(teams)}`,
      replay && `Guest replay: ${replay}`,
      crumbs && `Breadcrumbs: ${crumbs}`,
    ].filter(Boolean).join('\n');
    return { service: name, board: 15, ticket: !server && Number(count) >= 3 && Number(users) >= 2, message: firstException(exceptions) ?? '$exception', route: route ?? '', stack, ts: iso(last), count };
  });
}

export function parseRageClicks(data) {
  return rows(data, 100).filter(([, count, users]) => Number(count) >= 10 && Number(users) >= 2).map(([pathname, count, users, last]) => {
    const route = maskRoute(pathname);
    return { service: 'posthog-friction', board: 15, ticket: true, message: `Rage-click spike on ${route}`, route, stack: `Users affected: ${Number(users)}\nRage clicks: ${Number(count)}\nMasked route: ${route}`, ts: iso(last), count: Number(count) };
  });
}

export function parseBillingFailures(data) {
  return rows(data, 100).map(([fingerprint, count, last, teams, sampleMessage, sampleUrl]) => {
    const stableKey = String(fingerprint ?? '').replace(/[^A-Za-z0-9:_-]/g, '').slice(0, 48) || 'unknown';
    const route = maskRoute(pathOf(sampleUrl));
    const shortMessage = String(firstException(sampleMessage) ?? 'billing exception').replace(/\s+/g, ' ').trim().slice(0, 160);
    return { service: 'posthog-billing', board: 15, ticket: true, message: `Billing failure (${stableKey})`, route, stack: `Sample: ${shortMessage}\nTeams affected: ${Number(teams)}\nFailures: ${Number(count)}\nRoute: ${route}`, ts: iso(last), count: Number(count) };
  });
}

const safeLabel = value => String(value ?? '').replace(/[^A-Za-z0-9._:/-]/g, '').slice(0, 80) || 'unknown';
const safeLabels = values => (Array.isArray(values) ? values : []).filter(value => /^[a-z0-9_]{1,40}$/.test(value)).sort().join(', ') || 'not recorded';

export function parseClientAiOutages(data) {
  return rows(data, 1000).filter(([, , , , failed, succeeded, rejected]) => {
    const failures = Number(failed);
    const successes = Number(succeeded);
    return Number(rejected) >= 1 || (successes === 0 ? failures >= 2 : failures >= 3 && failures >= successes);
  }).map(([team, user, provider, model, failed, succeeded, , last, classes, statuses, reasons]) => {
    const client = team ? `team ${safeLabel(team).slice(0, 13)}` : `user ${safeLabel(user)}`;
    const reason = safeLabels(reasons);
    return {
      service: 'posthog-client-ai', board: 15, ticket: true,
      message: `Client AI chat is failing: ${safeLabel(provider)} ${safeLabel(model)} (${client}, ${reason})`,
      route: '/api/ai/chat/stream',
      stack: `Client: ${client}\nFailed turns: ${Number(failed)}\nSuccessful turns: ${Number(succeeded)}\nError class: ${safeLabels(classes)}\nProvider status: ${safeLabels(statuses)}\nError reason: ${reason}`,
      ts: iso(last), count: Number(failed),
    };
  });
}

function queries(since, until) {
  const window = `timestamp > toDateTime('${new Date(since).toISOString()}') AND timestamp <= toDateTime('${new Date(until).toISOString()}')`;
  return {
    exceptions: `SELECT toString(properties.$exception_issue_id) AS issue_id, count() AS count, min(timestamp) AS first_seen, max(timestamp) AS last_seen, coalesce(toString(properties.ht_environment), toString(properties.$environment), if(properties.$current_url LIKE 'https://app.hypertask.ai/%', 'production-inferred-url', 'unknown')) AS environment, coalesce(toString(properties.ht_source), if(distinct_id = 'hypertask-app', 'server', if(properties.$lib = 'web', 'browser', toString(properties.$lib)))) AS source, toString(properties.$exception_list) AS exceptions, toString(properties.$current_url) AS url, uniqExact(distinct_id) AS affected_users, anyIf(toString(properties.ht_breadcrumbs), properties.ht_breadcrumbs IS NOT NULL AND properties.ht_breadcrumbs != '') AS breadcrumbs, anyIf(toString(properties.$session_id), toString(distinct_id) != 'hypertask-app' AND (not match(toString(distinct_id), '^[0-9]+$') OR properties.is_guest = true OR properties.$recording_status = 'active') AND properties.$session_id IS NOT NULL AND properties.$session_id != '') AS guest_session_id, ${TEAMS} AS affected_teams FROM events WHERE event = '$exception' AND ${PRODUCTION} AND ${window} GROUP BY issue_id, environment, source, exceptions, url ORDER BY count DESC LIMIT 10000`,
    rageClicks: `SELECT toString(properties.$pathname) AS pathname, count() AS count, uniqExact(distinct_id) AS users, max(timestamp) AS last_seen FROM events WHERE event = '$rageclick' AND ${PRODUCTION} AND ${window} GROUP BY pathname HAVING count() >= 10 AND uniqExact(distinct_id) >= 2 ORDER BY count DESC LIMIT 100`,
    billingFailures: `SELECT coalesce(toString(properties.ht_fingerprint), toString(properties.$exception_issue_id)) AS fingerprint, count() AS count, max(timestamp) AS last_seen, ${TEAMS} AS affected_teams, any(toString(properties.$exception_list)) AS sample_message, any(coalesce(toString(properties.ht_url), toString(properties.$current_url))) AS sample_url FROM events WHERE event = '$exception' AND ${PRODUCTION} AND ${window} AND (properties.ht_stage = 'seat-billing' OR properties.ht_url LIKE '%/api/stripe%' OR properties.$current_url LIKE '%/api/stripe%') GROUP BY fingerprint ORDER BY count DESC LIMIT 100`,
    clientAi: `SELECT coalesce(toString(properties.ht_team_id), '') AS team, if(team = '', coalesce(toString(properties.ht_user_id), ''), '') AS user, coalesce(toString(properties.$ai_provider), '') AS provider, coalesce(toString(properties.$ai_model), '') AS model, countIf(properties.ht_outcome = 'failed') AS failed, countIf(properties.ht_outcome = 'ok') AS succeeded, countIf(properties.ht_outcome = 'failed' AND toString(properties.ht_provider_status) = '400' AND properties.ht_provider_error_type = 'invalid_request_error') AS rejected, maxIf(timestamp, properties.ht_outcome = 'failed') AS last_failed, groupUniqArrayIf(coalesce(toString(properties.ht_error_class), ''), properties.ht_outcome = 'failed') AS classes, groupUniqArrayIf(coalesce(toString(properties.ht_provider_status), ''), properties.ht_outcome = 'failed') AS statuses, groupUniqArrayIf(coalesce(toString(properties.ht_provider_error_reason), ''), properties.ht_outcome = 'failed') AS reasons FROM events WHERE event = 'ai_chat_turn' AND properties.ht_environment = 'production' AND ${window} GROUP BY team, user, provider, model HAVING failed > 0 ORDER BY failed DESC LIMIT 1000`,
  };
}

function posthogToken(env) {
  const readonly = env.POSTHOG_READONLY_API_KEY?.trim();
  if (readonly) return readonly;
  try {
    return key('posthog', 'POSTHOG_READONLY_API_KEY', env);
  } catch {}
  const full = env.POSTHOG_FULL_API_KEY?.trim();
  return full || key('posthog', 'POSTHOG_FULL_API_KEY', env);
}

export async function fetch({ since, until, env }) {
  const token = posthogToken(env);
  const projects = new Set([key('posthog', 'POSTHOG_PROJECT_ID', env), key('posthog', 'POSTHOG_SERVER_PROJECT_ID', env)]);
  const sql = queries(since, until);
  const output = [];
  for (const project of projects) {
    if (!/^\d+$/.test(project)) throw new Error('invalid PostHog project');
    const run = async statement => {
      const response = await query(`https://eu.posthog.com/api/projects/${project}/query/`, token, { query: { kind: 'HogQLQuery', query: statement }, refresh: 'force_blocking' });
      if (response.status !== 200) throw new Error(`PostHog HTTP ${response.status}`);
      return response.data;
    };
    output.push(...parseExceptions(await run(sql.exceptions), project));
    output.push(...parseRageClicks(await run(sql.rageClicks)));
    output.push(...parseBillingFailures(await run(sql.billingFailures)));
    output.push(...parseClientAiOutages(await run(sql.clientAi)));
  }
  return output;
}
