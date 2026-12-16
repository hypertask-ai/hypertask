import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Linter } from "eslint";
import parser from "@typescript-eslint/parser";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RULE_ID = "repeat-ui/patterns";
const paddingMessage = "Remove p-0 when using directional padding; Bootstrap .p-0 !important overrides it";
const thumbMessage = "Add left-0 to absolute switch thumbs inside <button> so centered button text-align does not shift the thumb";

const splitTokens = (value) => String(value).split(/\s+/).filter(Boolean);
const combineSets = (left, right) => left.flatMap((a) => right.map((b) => [...a, ...b]));

function nodeClassSets(node) {
  if (!node || typeof node !== "object") return [[]];
  switch (node.type) {
    case "Literal":
      return [typeof node.value === "string" ? splitTokens(node.value) : []];
    case "TemplateLiteral":
      return node.quasis.reduce(
        (sets, quasi, index) => {
          const withQuasi = combineSets(sets, [splitTokens(quasi.value.cooked ?? quasi.value.raw)]);
          const expression = node.expressions[index];
          return expression ? combineSets(withQuasi, nodeClassSets(expression)) : withQuasi;
        },
        [[]],
      );
    case "ConditionalExpression":
      return [...nodeClassSets(node.consequent), ...nodeClassSets(node.alternate)];
    case "LogicalExpression": {
      const left = nodeClassSets(node.left);
      const right = nodeClassSets(node.right);
      if (node.operator === "&&") return [...combineSets(left, right), ...left];
      if (node.operator === "||") return [...left, ...right];
      if (node.operator === "??") return [...left, ...right];
      return combineSets(left, right);
    }
    case "BinaryExpression":
      return node.operator === "+"
        ? combineSets(nodeClassSets(node.left), nodeClassSets(node.right))
        : [[]];
    case "CallExpression":
      return node.arguments.reduce((sets, argument) => combineSets(sets, nodeClassSets(argument)), [[]]);
    case "ArrayExpression":
      return node.elements.reduce((sets, element) => combineSets(sets, nodeClassSets(element)), [[]]);
    case "JSXExpressionContainer":
      return nodeClassSets(node.expression);
    case "TSAsExpression":
    case "TSNonNullExpression":
    case "TSInstantiationExpression":
    case "ParenthesizedExpression":
      return nodeClassSets(node.expression);
    default:
      return [[]];
  }
}

function classSets(node) {
  if (node?.type === "JSXExpressionContainer") return nodeClassSets(node.expression);
  return nodeClassSets(node);
}

function hasPaddingConflict(tokens) {
  return tokens.includes("p-0") && tokens.some(isDirectionalPadding);
}

function hasSwitchThumbConflict(tokens) {
  return tokens.some(isAbsolute) && tokens.some(isTranslateX) && !tokens.some(isLeftAnchor);
}

const baseToken = (token) => token.slice(token.lastIndexOf(":") + 1);
const isDirectionalPadding = (token) => /^!?(?:pr|pl|pt|pb|px|py)-/.test(baseToken(token));
const isAbsolute = (token) => /^!?absolute$/.test(baseToken(token));
const isTranslateX = (token) => /^!?-?translate-x-/.test(baseToken(token));
const isLeftAnchor = (token) => {
  const base = baseToken(token).replace(/^!/, "").replace(/!$/, "");
  return base.startsWith("left-") && base !== "left-auto";
};

function classNameAttribute(openingElement) {
  return openingElement?.attributes?.findLast(
    (attribute) => attribute.type === "JSXAttribute" && attribute.name?.name === "className",
  );
}

function isSwitchButton(node) {
  if (node?.type !== "JSXElement") return false;
  const opening = node.openingElement;
  if (opening?.name?.type !== "JSXIdentifier" || opening.name.name !== "button") return false;
  return opening.attributes.some((attribute) => {
    if (attribute.type !== "JSXAttribute" || attribute.name?.name !== "role") return false;
    if (attribute.value?.type === "Literal") return attribute.value.value === "switch";
    if (attribute.value?.type === "JSXExpressionContainer" && attribute.value.expression?.type === "Literal") {
      return attribute.value.expression.value === "switch";
    }
    return false;
  });
}

function insideSwitchButton(node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (isSwitchButton(parent)) return true;
  }
  return false;
}

const rule = {
  meta: {
    schema: [],
    messages: {
      paddingConflict: paddingMessage,
      switchThumb: thumbMessage,
    },
  },
  create(context) {
    return {
      JSXAttribute(node) {
        if (node.name?.name !== "className") return;
        if (classSets(node.value).some(hasPaddingConflict)) {
          context.report({ node, messageId: "paddingConflict" });
        }
      },
      JSXElement(node) {
        if (!insideSwitchButton(node)) return;
        const attribute = classNameAttribute(node.openingElement);
        if (!attribute) return;
        if (classSets(attribute.value).some(hasSwitchThumbConflict)) {
          context.report({ node: attribute, messageId: "switchThumb" });
        }
      },
    };
  },
};

export function repeatUiFindings(source, file = "src/components/Probe.tsx") {
  return new Linter({ cwd: root })
    .verify(source, [
      {
        files: ["**/*.{js,jsx,ts,tsx,mjs,cjs}"],
        languageOptions: { parser, parserOptions: { ecmaFeatures: { jsx: true } } },
        plugins: { "repeat-ui": { rules: { patterns: rule } } },
        rules: { [RULE_ID]: "error" },
      },
    ], {
      filename: resolve(root, file),
      allowInlineConfig: false,
    })
    .filter((finding) => finding.fatal || finding.ruleId === RULE_ID);
}

export function newRepeatUiFindings(baseSource, headSource, file) {
  const baseFindings = baseSource === null ? [] : repeatUiFindings(baseSource, file).filter((finding) => !finding.fatal);
  const headFindings = repeatUiFindings(headSource, file);
  if (headFindings.some((finding) => finding.fatal)) return headFindings;
  const kind = (finding) => `${finding.ruleId}\0${finding.message}`;
  const before = Map.groupBy(baseFindings, kind);
  const after = Map.groupBy(headFindings, kind);
  const baseLines = (baseSource ?? "").split("\n");
  const headLines = headSource.split("\n");
  const results = [];
  for (const [kindKey, findings] of after) {
    const extra = findings.length - (before.get(kindKey)?.length ?? 0);
    if (extra <= 0) continue;
    const baseline = new Map();
    for (const finding of before.get(kindKey) ?? []) {
      const text = baseLines[finding.line - 1]?.trim() ?? "";
      baseline.set(text, (baseline.get(text) ?? 0) + 1);
    }
    const added = [];
    const familiar = [];
    for (const finding of findings) {
      const text = headLines[finding.line - 1]?.trim() ?? "";
      const remaining = baseline.get(text) ?? 0;
      if (remaining > 0) {
        baseline.set(text, remaining - 1);
        familiar.push(finding);
      } else {
        added.push(finding);
      }
    }
    results.push(...[...added, ...familiar.sort((a, b) => a.line - b.line)].slice(0, extra));
  }
  return results.sort((a, b) => a.line - b.line);
}

function git(args) {
  const result = spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr || `git ${args[0]} failed`);
  return result.stdout;
}

export function changedSources(fork, head) {
  const revisions = head ? [fork, head] : [fork];
  const fields = git(["diff", "--name-status", "-z", "-M", "--diff-filter=AMR", ...revisions, "--", "src"]).split("\0");
  const changed = [];
  for (let index = 0; index < fields.length - 1;) {
    const status = fields[index++];
    const from = status.startsWith("R") ? fields[index++] : undefined;
    const file = fields[index++];
    if (/\.[cm]?[jt]sx?$/.test(file)) changed.push({ file, baseFile: status.startsWith("A") ? null : from ?? file });
  }
  return changed;
}

export function checkRepeatUiPatterns(base, head) {
  const fork = git(["merge-base", base, head || "HEAD"]).trim();
  let failures = 0;
  for (const { file, baseFile } of changedSources(fork, head)) {
    const baseSource = baseFile === null ? null : git(["show", `${fork}:${baseFile}`]);
    const headSource = head ? git(["show", `${head}:${file}`]) : readFileSync(file, "utf8");
    for (const finding of newRepeatUiFindings(baseSource, headSource, file)) {
      console.error(`${file}:${finding.line}: ${finding.message}`);
      failures++;
    }
  }
  if (failures) throw new Error(`${failures} new repeat UI pattern violation(s); existing ones in unchanged code pass`);
  console.log("repeat UI patterns ok");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const base = process.argv[2] || git(["merge-base", "HEAD", "origin/production"]).trim();
    checkRepeatUiPatterns(base, process.argv[3] || "");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
