export const SKIP_FILE_PATTERN = /(?:^|\/)[^/]*(?:baseline|suppressions)[^/]*\.json$/;

export const SKIP_DIRECTORIES = ["eslint-local-rules/", ".github/", "config/"];

export const OWNER_PATTERN = /^@[a-z0-9][a-z0-9-]*$/;

export const EXPIRY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const AGENT_OWNER_PATTERN = /(?:agent|bot|runner|automation|claude|codex|cursor|gpt|noreply)/;

const SOURCE_FILE_PATTERN = /\.(?:[cm]?[jt]sx?)$/;

const CONFIG_LINE_PATTERN = /^\s*["']([^"']+)["'],?\s*$/;

const INLINE_DIRECTIVE_PATTERN = /eslint-disable(?:-next-line|-line)?\b(.*)$/;

const COMMENT_PATTERN = /^(?:\/\/|\/\*|\*|\{\/\*|<!--|<%--)/;

const INLINE_OWNER_PATTERN = /owner:\s*(@[a-z0-9][a-z0-9-]*)/i;

const INLINE_EXPIRY_PATTERN = /expires:\s*(\d{4}-\d{2}-\d{2})/i;

function flatten(value, prefix, out) {
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item !== null && typeof item === "object") flatten(item, prefix, out);
      else out.set(prefix ? `${prefix}/${item}` : String(item), 1);
    }
    return out;
  }
  if (value !== null && typeof value === "object") {
    if (typeof value.count === "number") {
      out.set(prefix, value.count);
      return out;
    }
    for (const [key, child] of Object.entries(value)) {
      flatten(child, prefix ? `${prefix}/${key}` : key, out);
    }
    return out;
  }
  out.set(prefix, typeof value === "number" ? value : 1);
  return out;
}

export function entryMap(contents, config = {}) {
  if (config.format === "config") {
    const found = new Map();
    for (const line of contents.split(/\r?\n/)) {
      const match = CONFIG_LINE_PATTERN.exec(line);
      if (!match) continue;
      found.set(match[1], (found.get(match[1]) ?? 0) + 1);
    }
    return found;
  }
  const parsed = JSON.parse(contents) ?? {};
  const pairs = config.keys
    ? config.keys.filter((key) => key in parsed).map((key) => [key, parsed[key]])
    : Object.entries(parsed);
  const found = new Map();
  for (const [key, value] of pairs) flatten(value, key, found);
  return found;
}

function approvalProblems(meta, today, label) {
  if (meta === null || typeof meta !== "object") {
    return [`${label}: approval names no rule, owner or expiry date.`];
  }
  const found = [];
  if (typeof meta.rule !== "string" || !meta.rule.trim()) {
    found.push(`${label}: approval names no rule.`);
  }
  if (typeof meta.owner !== "string" || !OWNER_PATTERN.test(meta.owner)) {
    found.push(`${label}: approval needs a human owner written as "@name".`);
  } else if (AGENT_OWNER_PATTERN.test(meta.owner)) {
    found.push(`${label}: "${meta.owner}" is not a human. An agent never approves its own exemption.`);
  }
  if (typeof meta.expires !== "string" || !EXPIRY_PATTERN.test(meta.expires) || Number.isNaN(Date.parse(meta.expires))) {
    found.push(`${label}: approval needs an expiry date written as "YYYY-MM-DD".`);
  } else if (meta.expires < today) {
    found.push(`${label}: approval expired on ${meta.expires}.`);
  }
  return found;
}

export function approvalProblemsForAll(approvals, registry, today) {
  const found = [];
  for (const [file, entries] of Object.entries(approvals ?? {})) {
    if (!registry[file]) {
      found.push(`scripts/lib/skip-approvals.json: "${file}" is not a listed skip list in scripts/lib/skip-lists.json.`);
    }
    for (const [path, meta] of Object.entries(entries ?? {})) {
      found.push(...approvalProblems(meta, today, `${file} -> "${path}"`));
    }
  }
  return found;
}

export function newSkipListProblems(headFiles, baseFiles, registry, today) {
  const before = new Set(baseFiles);
  const found = [];
  for (const file of headFiles) {
    if (before.has(file) || !SKIP_FILE_PATTERN.test(file)) continue;
    if (!SKIP_DIRECTORIES.some((directory) => file.startsWith(directory))) continue;
    const config = registry[file];
    if (!config) {
      found.push(`${file}: new skip list. Register it in scripts/lib/skip-lists.json with a rule, a human owner and an expiry date.`);
      continue;
    }
    found.push(...approvalProblems({ rule: config.rule, owner: config.owner, expires: config.expires }, today, `${file}: new skip list`));
  }
  return found;
}

export function entryProblems({ file, config, baseText, headText, approvals, today }) {
  const before = baseText === null ? new Map() : entryMap(baseText, config);
  const after = headText === null ? new Map() : entryMap(headText, config);
  const approved = approvals?.[file] ?? {};
  const found = [];
  for (const [path, count] of after) {
    const previous = before.get(path);
    if (previous !== undefined && typeof count === "number" && count <= previous) continue;
    const label = `${file} -> "${path}"`;
    const meta = approved[path];
    if (!meta) {
      found.push(`${label}: new exemption. Add scripts/lib/skip-approvals.json -> "${file}" -> "${path}" with a rule, a human owner and an expiry date.`);
      continue;
    }
    found.push(...approvalProblems(meta, today, label));
  }
  return found;
}

function addedLines(before, after) {
  const remaining = new Map();
  for (const line of before.split(/\r?\n/)) remaining.set(line, (remaining.get(line) ?? 0) + 1);
  const added = [];
  for (const line of after.split(/\r?\n/)) {
    const left = remaining.get(line) ?? 0;
    if (left > 0) remaining.set(line, left - 1);
    else added.push(line);
  }
  return added;
}

function inlineProblemsForLine(file, line, today) {
  const [, rest] = INLINE_DIRECTIVE_PATTERN.exec(line);
  const [rawRules, ...tailParts] = rest.split("--");
  const rules = rawRules.trim();
  const tail = tailParts.join("--");
  const label = `${file}: eslint-disable for ${rules || "every rule"}`;
  if (!rules || rules === "*") {
    return [`${label}: name the rule in the directive.`];
  }
  const owner = INLINE_OWNER_PATTERN.exec(tail)?.[1];
  const expires = INLINE_EXPIRY_PATTERN.exec(tail)?.[1];
  const found = [];
  if (!owner) found.push(`${label}: add "-- owner: @name" naming the human who approved it.`);
  if (!expires) found.push(`${label}: add "-- expires: YYYY-MM-DD" to the same comment.`);
  if (owner && expires) {
    found.push(...approvalProblems({ rule: rules, owner, expires }, today, label));
  }
  return found;
}

export function inlineProblems({ changedFiles, readBase, readHead, today }) {
  const found = [];
  for (const file of changedFiles) {
    if (!SOURCE_FILE_PATTERN.test(file)) continue;
    const before = readBase(file) ?? "";
    const after = readHead(file) ?? "";
    for (const line of addedLines(before, after)) {
      const trimmed = line.trimStart();
      if (!COMMENT_PATTERN.test(trimmed) || !INLINE_DIRECTIVE_PATTERN.test(trimmed)) continue;
      found.push(...inlineProblemsForLine(file, trimmed, today));
    }
  }
  return found;
}

export function audit({ changedFiles, headFiles, baseFiles, readBase, readHead, registry, approvals, today }) {
  const touched = new Set(changedFiles);
  const found = [
    ...approvalProblemsForAll(approvals, registry, today),
    ...newSkipListProblems(headFiles, baseFiles, registry, today),
  ];
  for (const [file, config] of Object.entries(registry)) {
    if (!touched.has(file)) continue;
    found.push(
      ...entryProblems({
        file,
        config,
        baseText: readBase(file),
        headText: readHead(file),
        approvals,
        today,
      }),
    );
  }
  found.push(...inlineProblems({ changedFiles, readBase, readHead, today }));
  return [...new Set(found)];
}
