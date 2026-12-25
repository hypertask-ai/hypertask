#!/usr/bin/env node
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { pathToFileURL } from "node:url";

export const SCOPE_DIRS = ["scripts", ".github/scripts", ".github/workflows", ".claude"];

const BINARY = /\.(?:png|jpe?g|gif|webp|avif|heic|ico|pdf|zip|gz|tgz|woff2?|ttf|otf|mp4|webm|mp3|wav|wasm|lock)$/i;

export const SKIPPED = new Set(["scripts/check-no-paid-api-tooling.mjs"]);

export const PROVIDER_PATTERNS = [
  ["@ai-sdk/gateway", "the Vercel AI Gateway client"],
  ["@ai-sdk/anthropic", "the pay-per-use Anthropic client"],
  ["@ai-sdk/openai", "the pay-per-use OpenAI client"],
  ["@ai-sdk/google", "the pay-per-use Google client"],
  ["@google/generative-ai", "the pay-per-use Google client"],
  ["ai-gateway.vercel.sh", "the Vercel AI Gateway endpoint"],
  ["api.anthropic.com", "the pay-per-use Anthropic endpoint"],
  ["api.openai.com", "the pay-per-use OpenAI endpoint"],
  ["generativelanguage.googleapis.com", "the pay-per-use Google endpoint"],
  ["openrouter.ai", "the pay-per-use OpenRouter endpoint"],
  ["OPENAI_API_KEY", "a pay-per-use OpenAI key"],
  ["ANTHROPIC_API_KEY", "a pay-per-use Anthropic key"],
  ["GOOGLE_GENERATIVE_AI_API_KEY", "a pay-per-use Google key"],
  ["OPENROUTER_API_KEY", "a pay-per-use OpenRouter key"],
  ["OPENROUTER_EVAL_KEY", "a pay-per-use OpenRouter eval key"],
];

export const FIX = "Agent, eval and CI tooling runs on subscriptions through `plan-pick --run`; delete the pay-per-use call, or get Valentin's yes and record the exemption in scripts/check-no-paid-api-tooling.mjs with an owner, reason and expiry.";

export const EXEMPTIONS = {
  ".claude/reference/architecture.md": { max: 2, reason: "architecture policy text describing app-side client-gift funding, not an agent tooling call" },
  ".claude/skills/update-ai-models/SKILL.md": { max: 7, reason: "documents the free provider model-list discovery that scripts/model-diff runs" },
  ".claude/skills/verify-qa/reference/feature-map/ai-usage.md": { max: 1, reason: "feature map of the app's own AI funding" },
  ".github/workflows/ai-model-watch.yml": { max: 2, reason: "passes keys to free model-list discovery only, with no inference call" },
  "scripts/ai-eval.cjs": { max: 3, reason: "manual live eval gated on AI_EVAL_LIVE=1 plus an operator key, with no CI or agent path", owner: "@valentinyeo", expires: "2027-06-30" },
  "scripts/brain-tag-eval.cjs": { max: 6, reason: "manual tag-quality eval run by hand against an operator key, with no CI or agent path", owner: "@valentinyeo", expires: "2027-06-30" },
  "scripts/brain-tag-grok-eval.cjs": { max: 3, reason: "manual tag-quality eval run by hand against an operator key, with no CI or agent path", owner: "@valentinyeo", expires: "2027-06-30" },
  "scripts/jev-inbox-eval.cjs": { max: 3, reason: "manual inbox-triage eval run by hand against the approved capped OpenRouter key, with no CI path", owner: "@valentinyeo", expires: "2027-06-30" },
  "scripts/model-auto-update.mjs": { max: 1, reason: "free public model-list discovery requested on HTPR-10627; sends no key and makes no inference call" },
  "scripts/model-diff": { max: 5, reason: "free provider model-list discovery for the daily catalog audit" },
  "scripts/pstack-verifier-eval.mjs": { max: 1, reason: "verifier evaluation harness that reads the approved capped OpenRouter key by hand" },
  "scripts/pstack-verifier-job.sh": { max: 1, reason: "runs the approved cross-model verifier with the capped OpenRouter key" },
  "scripts/pstack-verifier.mjs": { max: 6, reason: "the approved cross-model verifier; it refuses gateway and router hosts, so it names the hosts it blocks" },
  "scripts/task-writer-eval-pinned.cjs": { max: 2, reason: "manual pinned-model eval run by hand against the approved capped OpenRouter key, with no CI path", owner: "@valentinyeo", expires: "2027-06-30" },
  "scripts/task-writer-label-eval.cjs": { max: 6, reason: "manual label-quality eval run by hand against an operator key, with no CI or agent path", owner: "@valentinyeo", expires: "2027-06-30" },
  ".github/scripts/break-it-review.mjs": { max: 4, reason: "break-it review worker that reads the approved capped OpenRouter key in CI" },
  ".github/workflows/jev-inbox-eval.yml": { max: 1, reason: "passes the approved capped OpenRouter key to the manual inbox eval only" },
  ".github/workflows/pstack-verifier-eval.yml": { max: 2, reason: "passes the approved capped OpenRouter key to the verifier eval only" },
  ".github/workflows/pstack-verifier.yml": { max: 6, reason: "passes the approved capped OpenRouter key to the cross-model verifier only" },
  ".github/workflows/task-writer-eval.yml": { max: 1, reason: "passes the approved capped OpenRouter key to the manual task-writer eval only" },
  ".claude/skills/verify-qa/reference/verification-fleet.md": { max: 1, reason: "documents the dedicated OpenRouter key the production verification fleet bills to" },
};

const root = join(import.meta.dirname, "..");

export function scopedFiles(dir = root) {
  const files = [];
  for (const scope of SCOPE_DIRS) {
    for (const path of readdirSync(join(dir, scope), { recursive: true })) {
      const relativePath = `${scope}/${String(path).split(sep).join("/")}`;
      if (BINARY.test(relativePath) || SKIPPED.has(relativePath)) continue;
      const entry = lstatSync(join(dir, relativePath), { throwIfNoEntry: false });
      if (entry?.isFile()) files.push(relativePath);
    }
  }
  return files.sort();
}

export function referencesIn(path, text) {
  const found = [];
  text.split(/\r?\n/).forEach((line, index) => {
    for (const [pattern, description] of PROVIDER_PATTERNS) {
      if (line.includes(pattern)) found.push({ path, line: index + 1, pattern, description });
    }
  });
  return found;
}

export function countsOf(files, read) {
  const counts = new Map();
  const firstHit = new Map();
  for (const path of files) {
    const hits = referencesIn(path, read(path));
    if (hits.length === 0) continue;
    counts.set(path, hits.length);
    firstHit.set(path, hits[0]);
  }
  return { counts, firstHit };
}

export function problems(files, read) {
  const found = [];
  const { counts, firstHit } = countsOf(files, read);
  for (const [path, count] of counts) {
    const exemption = EXEMPTIONS[path];
    if (!exemption) {
      const hit = firstHit.get(path);
      found.push(`${hit.path}:${hit.line} calls ${hit.description}, with no recorded authorisation. ${FIX}`);
      continue;
    }
    if (count > exemption.max) found.push(`${path} has ${count} pay-per-use references, more than the ${exemption.max} recorded. ${FIX}`);
    if (count < exemption.max) found.push(`${path} has ${count} pay-per-use references, fewer than the ${exemption.max} recorded; lower or remove the exemption.`);
  }
  return found;
}

export function staleProblems(counts, today = new Date().toISOString().slice(0, 10)) {
  const found = [];
  for (const [path, exemption] of Object.entries(EXEMPTIONS)) {
    if (!counts.has(path)) {
      found.push(`${path} is exempt with no pay-per-use reference left; remove the exemption.`);
      continue;
    }
    if (exemption.expires && exemption.expires < today) found.push(`${path} exemption expired on ${exemption.expires}; get Valentin's yes or move the work onto subscriptions.`);
  }
  return found;
}

export function check(dir = root) {
  const files = scopedFiles(dir);
  const read = (path) => readFileSync(join(dir, path), "utf8");
  return [...problems(files, read), ...staleProblems(countsOf(files, read).counts)];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const found = check();
  if (found.length) {
    console.error(found.join("\n"));
    process.exitCode = 1;
  }
}
