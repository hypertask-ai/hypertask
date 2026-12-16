'use strict';
const REVIEW_ORDER = ['codex', 'claude', 'deepseek'];
const DEEPSEEK_MODEL = 'deepseek-v4.1-flash';
const DEEPSEEK_URL = 'https://opencode.ai/inference/go/v1/chat/completions';
const UNAVAILABLE_STATUSES = new Set([401, 402, 403, 429, 503]);
const UNAVAILABLE_REASON = /quota|usage limit|rate.?limit|plan is out|out of (?:tokens|quota|usage|credits)|exhausted|overloaded|unavailable|too many requests|http (?:401|402|403|429|503)\b/i;
const SWITCH_STATE = /<!-- review-switch:v1 (\{.*?\}) -->/s;
const SWITCH_AUTHOR = 'hypertask-runners';
const isApp = login => String(login ?? '').replace(/\[bot\]$/, '') === SWITCH_AUTHOR;

function isUnavailable({ status, message = '', stderr = '', stdout = '' } = {}) {
  if (UNAVAILABLE_STATUSES.has(Number(status))) return true;
  return UNAVAILABLE_REASON.test([message, stderr, stdout].map(String).join('\n'));
}

function selectReviewer({ requested, unavailable = [] } = {}) {
  const order = REVIEW_ORDER.includes(requested) ? REVIEW_ORDER : ['codex', ...REVIEW_ORDER.slice(1)];
  const blocked = new Set(unavailable);
  const start = order.indexOf(requested);
  for (let index = Math.max(start, 0); index < order.length; index += 1) {
    if (!blocked.has(order[index])) return order[index];
  }
  return null;
}

function reviewerFromIssues(issues, unavailable = []) {
  let requested = 'codex';
  for (const issue of issues ?? []) {
    if (issue.pull_request || !isApp(issue.user?.login)) continue;
    try {
      const reviewer = JSON.parse(SWITCH_STATE.exec(String(issue.body ?? ''))?.[1] ?? 'null')?.reviewer;
      if (REVIEW_ORDER.includes(reviewer)) { requested = reviewer; break; }
    } catch {}
  }
  return selectReviewer({ requested, unavailable });
}

module.exports = { REVIEW_ORDER, DEEPSEEK_MODEL, DEEPSEEK_URL, isUnavailable, selectReviewer, reviewerFromIssues };
