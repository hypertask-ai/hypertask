'use strict';

const CODEX_LOGIN = 'chatgpt-codex-connector';
const CONTEXTS = ['ai-review', 'claude-review'];
const STATUS_DESCRIPTION_LIMIT = 140;
const REVIEW_STATE = /<!-- codex-review-state:v1 (\{.*?\}) -->/s;
const BADGES = [/\bP([0-9]) Badge/g, /badge\/P([0-9])-/g, /\[P([0-9])\]/g, /\bP([0-9])\b/g];

const isCodex = login => String(login ?? '').replace(/\[bot\]$/, '') === CODEX_LOGIN;

const { reviewerFromIssues, selectReviewer } = require('./review-fallback.cjs');

const REVIEWER_MODELS = { claude: /^claude-sonnet/, deepseek: /^deepseek-v4\.1-flash$/ };
const REVIEWER_NAMES = { claude: 'Claude Sonnet', deepseek: 'deepseek-v4.1-flash' };
const CLAUDE_REVIEW_STATE = /<!-- claude-review:v1 (\{.*?\}) -->/s;
const SWITCH_LABEL = 'review-switch';

const isClaudeReviewAuthor = login => String(login ?? '').replace(/\[bot\]$/, '') === 'github-actions';

function reviewModelFor(state, reviewer) {
  const model = String(state?.model ?? '');
  const modelPattern = REVIEWER_MODELS[reviewer];
  if (!modelPattern) return null;
  if (modelPattern.test(model)) {
    if (reviewer === 'claude' && state?.reviewer === 'deepseek') return null;
    if (reviewer === 'deepseek' && state?.reviewer && state.reviewer !== 'deepseek') return null;
    return reviewer;
  }
  const fallbackModel = /^deepseek-v4\.1-flash$/;
  if (reviewer === 'claude' && fallbackModel.test(model)
      && state?.reviewer === 'deepseek' && state?.auth === 'opencode' && state?.fallbackFor === 'claude') {
    return 'deepseek';
  }
  return null;
}

function claudeResultFor(comments, headOid, reviewer) {
  if (!REVIEWER_MODELS[reviewer]) return null;
  const short = headOid.slice(0, 7);
  for (const comment of [...(comments ?? [])].reverse()) {
    if (!isClaudeReviewAuthor(comment.author)) continue;
    const raw = [...String(comment.body ?? '').matchAll(new RegExp(CLAUDE_REVIEW_STATE.source, 'gs'))].at(-1)?.[1];
    if (!raw) continue;
    let state;
    try {
      state = JSON.parse(raw);
    } catch {
      continue;
    }
    if (state?.sha !== headOid) continue;
    const resultModel = reviewModelFor(state, reviewer);
    if (!resultModel) continue;
    if (!['APPROVE', 'CONCERNS'].includes(state.verdict) || !Number.isInteger(state.blocking) || state.blocking < 0) continue;
    const evidence = comment.url ?? '';
    const name = resultModel === reviewer
      ? REVIEWER_NAMES[reviewer]
      : `${REVIEWER_NAMES[resultModel]} fallback for ${REVIEWER_NAMES[reviewer]}`;
    return state.blocking > 0
      ? { state: 'failure', description: `${name} reviewed ${short}: ${state.blocking} blocker/major finding(s)`, evidence }
      : { state: 'success', description: `${name} reviewed ${short}: no blocker/major findings`, evidence };
  }
  return null;
}

function priorityOf(body) {
  for (const pattern of BADGES) {
    const levels = [...String(body ?? '').matchAll(pattern)].map(match => Number(match[1]));
    if (levels.length) return Math.min(...levels);
  }
  return null;
}

const blocks = body => (priorityOf(body) ?? 0) <= 1;

const UNREAD = 'Further comments were not read.';
const commentBody = comment => (typeof comment === 'string' ? comment : String(comment?.body ?? ''));
const commentCommit = (comment, review) => (typeof comment === 'string' ? review.commit : comment?.commit ?? review.commit);

const WIDEN_DEFAULT_MODE_PATTERNS = [
  /\bdefaultMode\s+(?:should|must|needs to)\s+(?:be\s+)?["']?EVERYONE\b/i,
  /\bdefault\s+mode\s+(?:should|must|needs to)\s+(?:be\s+)?EVERYONE\b/i,
  /\b(?:Set|Default)\s+defaultMode\s+to\s+EVERYONE\b/i,
  /\b(?:Default|Set)\s+(?:the\s+)?(?:feature\s+)?flag\s+to\s+Everyone\b/i,
  /\b(?:Default|Set)\s+(?:this\s+)?visible\s+UI[\s\S]{0,80}\b(?:to\s+)?Everyone\b/i,
];

function ownerQaVisualReleaseOnlyFinding(body) {
  const text = String(body ?? '');
  if (!WIDEN_DEFAULT_MODE_PATTERNS.some(pattern => pattern.test(text))) return false;
  const demandsEveryoneDefault = /\bdefaultMode\s+(?:should|must|needs to)\s+(?:be\s+)?["']?EVERYONE\b/i.test(text)
    || /\b(?:Set|Default)\s+defaultMode\s+to\s+EVERYONE\b/i.test(text);
  if (/\b(?:authorization|auth|security)\s+fix\b/i.test(text) && /\bbefore\b[\s\S]{0,160}\bEveryone\b/i.test(text) && !demandsEveryoneDefault) {
    return false;
  }
  if (/\bOWNER_AND_QA\b[\s\S]{0,120}\b(?:is\s+not|isn't)\s+protection\b/i.test(text) && !demandsEveryoneDefault) {
    return false;
  }
  return true;
}

function featureFlagGatePassed(contexts) {
  const entry = (contexts ?? []).find(c => c.context === 'feature-flag-gate');
  return entry && String(entry.state).toLowerCase() === 'success';
}

function waivedOwnerQaVisualReleaseFinding(body, contexts) {
  return featureFlagGatePassed(contexts) && ownerQaVisualReleaseOnlyFinding(body);
}

function codeReviewStateFor(comments, headOid) {
  for (const comment of [...comments].reverse()) {
    if (!isCodex(comment.author)) continue;
    const raw = REVIEW_STATE.exec(comment.body ?? '')?.[1];
    if (!raw) continue;
    try {
      const state = JSON.parse(raw).code_review;
      if (state?.commit_sha === headOid) return { ...state, url: comment.url ?? '', updatedAt: comment.updatedAt };
    } catch {
      continue;
    }
  }
  return null;
}

const CLEAN_RECEIPT = /Didn['’]t find any major issues[\s\S]{0,500}?Reviewed commit:\**\s*`([0-9a-f]{10,40})`/i;

function cleanHeadReceipt(comments, headOid) {
  for (const comment of [...(comments ?? [])].sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0))) {
    if (!isCodex(comment.author)) continue;
    const match = CLEAN_RECEIPT.exec(String(comment.body ?? ''));
    if (match && headOid.startsWith(match[1])) return comment;
  }
  return null;
}

function evaluate(pr) {
  const short = pr.headOid.slice(0, 7);
  const codexReviews = pr.reviews.filter(review => isCodex(review.author));
  const headReviews = codexReviews.filter(review => review.commit === pr.headOid);
  const staleReviews = codexReviews.filter(review => review.commit !== pr.headOid);
  const summary = codeReviewStateFor(pr.comments, pr.headOid);
  const receipt = cleanHeadReceipt(pr.comments, pr.headOid);
  const receiptUrl = receipt?.url ?? '';
  const summaryClean = summary?.status === 'completed' && (
    summary.has_any_findings === false || summary.has_unresolved_findings === false);
  const reviewedAt = Math.max(0, ...[
    ...headReviews.map(review => review.submittedAt),
    summaryClean ? summary.updatedAt : null,
    summary?.status === 'completed' ? receipt?.createdAt : null,
  ].map(value => Date.parse(value) || 0));
  const unclearedReviews = staleReviews.filter(review =>
    !(Date.parse(review.submittedAt) > 0 && Date.parse(review.submittedAt) < reviewedAt));
  const remappedBodies = unclearedReviews.flatMap(review => review.comments.filter(
    comment => commentCommit(comment, review) === pr.headOid)).map(commentBody);
  const unreadStale = unclearedReviews.some(review => review.comments.some(comment => commentBody(comment) === UNREAD));

  const rawHeadBlocking = headReviews.flatMap(review => review.comments.length
    ? review.comments.map(commentBody).filter(blocks)
    : priorityOf(review.body) !== null && blocks(review.body) ? [review.body] : []);
  const rawStaleBlocking = remappedBodies.filter(blocks).concat(unreadStale ? [UNREAD] : []);
  const rawBlocking = rawHeadBlocking.concat(rawStaleBlocking);
  const headBlocking = rawHeadBlocking.filter(body => !waivedOwnerQaVisualReleaseFinding(body, pr.statusContexts));
  const staleBlocking = rawStaleBlocking.filter(body => !waivedOwnerQaVisualReleaseFinding(body, pr.statusContexts));
  const blocking = headBlocking.concat(staleBlocking);
  const claudeResult = claudeResultFor(pr.comments, pr.headOid, pr.reviewer);
  const claudeClearsStale = staleBlocking.length > 0 && claudeResult?.state === 'success';

  if (headBlocking.length || (staleBlocking.length && !claudeClearsStale)) {
    if (!headBlocking.length && claudeResult?.state === 'failure') return claudeResult;
    const levels = blocking.map(priorityOf);
    const worst = levels.includes(0) ? 'P0' : levels.includes(1) ? 'P1' : 'unrated';
    return {
      state: 'failure',
      description: `Codex review of ${short} raised ${blocking.length} finding(s), worst ${worst}`,
      evidence: codexReviews.find(review => review.url)?.url ?? '',
    };
  }
  if (claudeClearsStale) return claudeResult;
  if (rawBlocking.length) {
    return {
      state: 'success',
      description: `Codex reviewed ${short}; feature-flag gate allowed Owner + QA release`,
      evidence: codexReviews.findLast(review => review.url)?.url ?? '',
    };
  }
  if (headReviews.length || remappedBodies.length) {
    return {
      state: 'success',
      description: `Codex reviewed ${short} and raised no P0 or P1 findings`,
      evidence: codexReviews.findLast(review => review.url)?.url ?? '',
    };
  }
  if (summary?.status === 'completed' && receiptUrl) {
    return {
      state: 'success',
      description: `Codex reviewed ${short} and raised no P0 or P1 findings`,
      evidence: receiptUrl,
    };
  }

  if (summary?.status === 'completed') {
    if (summary.has_unresolved_findings === false || summary.has_any_findings === false
        || summary.has_unresolved_findings === true) {
      const noneLeft = summary.has_unresolved_findings === false && summary.has_any_findings === true;
      const p2Only = summary.has_unresolved_findings === true;
      return {
        state: 'success',
        description: p2Only
          ? `Codex completed its review of ${short}; remaining findings are P2 or lower`
          : noneLeft
            ? `Codex completed its review of ${short} with no unresolved findings`
            : `Codex completed its review of ${short} with no findings`,
        evidence: summary.url,
      };
    }
  }
  if (claudeResult) return claudeResult;
  return { state: 'pending', description: `Waiting for the Codex review of ${short}`, evidence: '' };
}

async function readPull(github, owner, repo, number) {
  const { data: pull } = await github.rest.pulls.get({ owner, repo, pull_number: number });
  if (pull.state !== 'open' || pull.base.ref !== 'production' || pull.head.repo?.full_name !== pull.base.repo.full_name) return null;
  const params = { owner, repo, pull_number: number, per_page: 100 };
  const reviews = await github.paginate(github.rest.pulls.listReviews, params);
  const reviewComments = await github.paginate(github.rest.pulls.listReviewComments, params);
  const issueComments = await github.paginate(github.rest.issues.listComments, { owner, repo, issue_number: number, per_page: 100 });
  const history = await github.paginate(github.rest.repos.listCommitStatusesForRef, { owner, repo, ref: pull.head.sha, per_page: 100 });
  const latest = new Map();
  for (const entry of history) if (!latest.has(entry.context)) latest.set(entry.context, entry);
  return {
    number: pull.number, isDraft: pull.draft, isCrossRepository: false, headRefOid: pull.head.sha,
    commits: { nodes: [{ commit: { oid: pull.head.sha, status: { contexts: [...latest.values()] } } }] },
    reviews: {
      pageInfo: { hasPreviousPage: false },
      nodes: reviews.map(review => ({
        author: review.user, url: review.html_url, body: review.body, submittedAt: review.submitted_at, commit: { oid: review.commit_id },
        comments: {
          pageInfo: { hasNextPage: false },
          nodes: reviewComments.filter(comment => comment.pull_request_review_id === review.id).map(comment => ({
            body: comment.body, author: comment.user, replyTo: comment.in_reply_to_id, commit: { oid: comment.commit_id },
          })),
        },
      })),
    },
    comments: { nodes: issueComments.map(comment => ({ author: comment.user, url: comment.html_url, body: comment.body, createdAt: comment.created_at, updatedAt: comment.updated_at })) },
  };
}

function evaluateNode(node, reviewer) {
  const head = node.commits.nodes[0]?.commit;
  return evaluate({
    reviewer,
    headOid: node.headRefOid,
    statusContexts: head?.status?.contexts ?? [],
    reviews: node.reviews.nodes.map(review => ({
      author: review.author?.login, url: review.url, body: review.body, commit: review.commit?.oid, submittedAt: review.submittedAt,
      comments: review.comments.nodes.filter(comment => !comment.replyTo && isCodex(comment.author?.login)).map(comment => ({ body: comment.body ?? '', commit: comment.commit?.oid })).concat(review.comments.pageInfo.hasNextPage ? [UNREAD] : []),
    })),
    comments: node.comments.nodes.map(comment => ({ ...comment, author: comment.author?.login })),
  });
}

async function publishResult({ github, owner, repo, sha, prNumber, serverUrl, result, existingContexts, commentBodies, reviewer, recheck }) {
  const description = [result.description, result.evidence].filter(Boolean).join(' ').slice(0, STATUS_DESCRIPTION_LIMIT);
  const existing = new Map(existingContexts.map(entry => [entry.context, entry]));
  const detailsUrl = result.evidence || `${serverUrl}/${owner}/${repo}/pull/${prNumber}`;
  const checkConclusion = { success: 'success', failure: 'failure' }[result.state] ?? null;
  let latestCheckByName = new Map();
  if (checkConclusion) {
    const headCheckRuns = await github.paginate(github.rest.checks.listForRef, {
      owner, repo, ref: sha, per_page: 100,
    });
    for (const check of headCheckRuns) {
      if (!CONTEXTS.includes(check.name)) continue;
      const prior = latestCheckByName.get(check.name);
      if (!prior || Date.parse(check.started_at) > Date.parse(prior.started_at)) {
        latestCheckByName.set(check.name, check);
      }
    }
  }
  const marker = `reviewed-commit: ${sha}`;
  const alreadyApproved = commentBodies.some(text => text.includes(marker) && /^APPROVE/.test(text));
  const writePending = CONTEXTS.some(statusContext => {
    const previous = existing.get(statusContext);
    const existingCheck = latestCheckByName.get(statusContext);
    return !previous
      || !(result.state === 'pending' || (previous.state.toLowerCase() === result.state && previous.description === description))
      || (Boolean(checkConclusion) && !(existingCheck?.status === 'completed' && existingCheck.conclusion === checkConclusion));
  }) || (result.state === 'success' && !alreadyApproved);
  if (result.state === 'success' && recheck && writePending && (await recheck())?.state !== 'success') return false;
  for (const statusContext of CONTEXTS) {
    const previous = existing.get(statusContext);
    const unchanged = previous && previous.state.toLowerCase() === result.state && previous.description === description;
    if (!previous || !(result.state === 'pending' || unchanged)) {
      await github.rest.repos.createCommitStatus({
        owner, repo, sha, state: result.state, context: statusContext, description,
        target_url: detailsUrl,
      });
    }
    if (checkConclusion) {
      const existingCheck = latestCheckByName.get(statusContext);
      const checkOk = existingCheck?.status === 'completed' && existingCheck.conclusion === checkConclusion;
      if (!checkOk) {
        await github.rest.checks.create({
          owner, repo, name: statusContext, head_sha: sha, status: 'completed',
          conclusion: checkConclusion, details_url: detailsUrl,
          output: { title: statusContext, summary: description },
        });
      }
    }
  }
  if (result.state === 'success' && !alreadyApproved) {
    await github.rest.issues.createComment({
      owner, repo, issue_number: prNumber,
      body: `APPROVE\n\n${result.description}.${result.evidence ? ` ${result.description.startsWith(REVIEWER_NAMES[reviewer] ?? '\u0000') ? REVIEWER_NAMES[reviewer] : 'Codex'} review: ${result.evidence}` : ''}\n\n${marker}\n<!-- codex-review-gate -->`,
    });
  }
  return true;
}

async function run({ github, context, core, single = 0 }) {
  const { owner, repo } = context.repo;
  const only = context.payload.pull_request?.number ?? context.payload.issue?.number ?? 0;
  let reviewer = 'codex';
  const unavailable = String(process.env.REVIEW_UNAVAILABLE ?? '').split(',').map(value => value.trim()).filter(Boolean);
  try {
    const { data } = await github.rest.issues.listForRepo({ owner, repo, labels: SWITCH_LABEL, state: 'open', per_page: 10 });
    reviewer = reviewerFromIssues(data, unavailable);
  } catch (error) {
    reviewer = selectReviewer({ requested: 'codex', unavailable });
    core.warning(`review switch unreadable, using ${reviewer}: ${error.message}`);
  }
  core.info(`reviewer: ${reviewer}`);

  const numbers = only
    ? [only]
    : single
      ? [single]
      : (await github.paginate(github.rest.pulls.list, { owner, repo, state: 'open', base: 'production', per_page: 100 })).map(pull => pull.number);
  const nodes = [];
  for (const number of numbers) {
    const node = await readPull(github, owner, repo, number);
    if (node) nodes.push(node);
  }

  for (const node of nodes) {
    const head = node.commits.nodes[0]?.commit;
    if (node.isCrossRepository || head?.oid !== node.headRefOid || node.reviews.pageInfo.hasPreviousPage) continue;
    const result = evaluateNode(node, reviewer);

    const requestMarker = `<!-- codex-review-request:${node.headRefOid} -->`;
    const comments = node.comments.nodes.map(comment => ({ ...comment, author: comment.author?.login }));
    const running = codeReviewStateFor(comments, node.headRefOid)?.status === 'running';
    const requested = comments.some(comment =>
      String(comment.author ?? '').replace(/\[bot\]$/, '') === 'github-actions' && comment.body?.includes(requestMarker));
    if (result.state === 'pending' && reviewer === 'codex' && !node.isDraft && !running && !requested) {
      const current = await github.rest.pulls.get({ owner, repo, pull_number: node.number });
      if (current.data.head.sha === node.headRefOid && current.data.state === 'open' && !current.data.draft) {
        const created = await github.rest.issues.createComment({
          owner, repo, issue_number: node.number,
          body: `@codex review\n\nReview the current head ${node.headRefOid}.\n${requestMarker}`,
        });
        const after = await github.paginate(github.rest.issues.listComments, { owner, repo, issue_number: node.number, per_page: 100 });
        const markers = after.filter(comment =>
          String(comment.user?.login ?? '').replace(/\[bot\]$/, '') === 'github-actions' && comment.body?.includes(requestMarker));
        const keep = Math.min(created.data.id, ...markers.map(comment => comment.id));
        for (const comment of markers) {
          if (comment.id !== keep) await github.rest.issues.deleteComment({ owner, repo, comment_id: comment.id });
        }
      }
    }

    const published = await publishResult({
      github, owner, repo, sha: node.headRefOid, prNumber: node.number, serverUrl: context.serverUrl, result, reviewer,
      existingContexts: head.status?.contexts ?? [],
      commentBodies: node.comments.nodes.map(comment => comment.body ?? ''),
      recheck: async () => {
        const fresh = await readPull(github, owner, repo, node.number);
        return fresh ? evaluateNode(fresh, reviewer) : null;
      },
    });
    core.info(published
      ? `PR #${node.number} ${node.headRefOid.slice(0, 7)}: ${result.state}. ${result.description}`
      : `PR #${node.number} ${node.headRefOid.slice(0, 7)}: the review state changed before publish, so this run published nothing`);
  }
}

module.exports = {
  evaluate,
  publishResult,
  claudeResultFor,
  reviewerFromIssues,
  priorityOf,
  blocks,
  isCodex,
  codeReviewStateFor,
  run,
  featureFlagGatePassed,
  ownerQaVisualReleaseOnlyFinding,
  waivedOwnerQaVisualReleaseFinding,
};
