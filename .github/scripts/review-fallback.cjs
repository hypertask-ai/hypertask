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
  return UNAVAILABLE_STATUSES.has(Number(status)) || UNAVAILABLE_REASON.test([message, stderr, stdout].map(String).join('\n'));
}
function selectReviewer({ requested, unavailable = [] } = {}) {
  const order = REVIEW_ORDER.includes(requested) ? REVIEW_ORDER : ['codex', ...REVIEW_ORDER.slice(1)];
  const index = order.findIndex((name, position) => position >= order.indexOf(requested) && !unavailable.includes(name));
  return index >= 0 ? order[index] : null;
}
function reviewerFromIssues(issues, unavailable = []) {
  let requested = 'codex';
  for (const issue of issues ?? []) {
    if (issue.pull_request || !isApp(issue.user?.login)) continue;
    let reviewer;
    try { reviewer = JSON.parse(SWITCH_STATE.exec(String(issue.body ?? ''))?.[1] ?? 'null')?.reviewer; } catch {}
    if (REVIEW_ORDER.includes(reviewer)) { requested = reviewer; break; }
  }
  return selectReviewer({ requested, unavailable });
}
module.exports = { REVIEW_ORDER, DEEPSEEK_MODEL, DEEPSEEK_URL, isUnavailable, selectReviewer, reviewerFromIssues };
