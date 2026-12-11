const HOOKS_WITH_DEPS = new Set(["useEffect", "useLayoutEffect", "useMemo", "useCallback"]);

const escapePattern = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const mentions = (text, name) => new RegExp(`(?<![A-Za-z0-9_$-])${escapePattern(name)}(?![A-Za-z0-9_$-])`).test(text);

function parseSource(filePath, source, ts) {
  const kind = filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : filePath.endsWith(".jsx") ? ts.ScriptKind.JSX : /\.(?:ts|mts|cts)$/.test(filePath) ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const file = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, kind);
  return file.parseDiagnostics.length ? null : file;
}
function wholeLineSpan(source, start, end) {
  const lineStart = source.lastIndexOf("\n", start - 1) + 1, newline = source.indexOf("\n", end), lineEnd = newline < 0 ? source.length : newline + 1;
  return source.slice(lineStart, start).trim() !== "" || source.slice(end, lineEnd).trim() !== "" ? null : [lineStart, lineEnd];
}
function applyEdits(source, edits) {
  let cursor = source.length, next = source;
  for (const [start, end, text] of [...edits].sort((left, right) => right[0] - left[0] || right[1] - left[1])) {
    if (start < 0 || end < start || end > cursor) return null;
    next = next.slice(0, start) + text + next.slice(end);
    cursor = start;
  }
  return next;
}

export function foldFlagOnExtended(filePath, source, symbol, ts) {
  if (!mentions(source, symbol)) return source;
  let current = source;
  for (let pass = 0; pass < 5; pass += 1) {
    const next = foldOnce(filePath, current, symbol, ts);
    if (next === null || next === current) return next;
    current = next;
  }
  return current;
}

function foldOnce(filePath, source, symbol, ts) {
  const file = parseSource(filePath, source, ts);
  if (!file) return null;
  const aliases = new Set(), bindings = [], edits = [];
  let blocked = false;
  const isSymbol = (node) => Boolean(node) && ts.isIdentifier(node) && node.text === symbol;
  const isCall = (node, name) => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name;
  const finish = (text) => parseSource(filePath, text, ts) && !mentions(text, symbol) ? text : null;
  const lineEdit = (node) => {
    const span = wholeLineSpan(source, node.getStart(file), node.getEnd());
    if (span) edits.push([span[0], span[1], ""]); else blocked = true;
  };
  const hoist = (child) => {
    if (ts.isFunctionLike(child)) return;
    if (ts.isVariableDeclarationList(child) && !(child.flags & ts.NodeFlags.BlockScoped)) blocked = true;
    ts.forEachChild(child, hoist);
  };
  function base(node) {
    if (ts.isParenthesizedExpression(node)) return base(node.expression);
    if (ts.isAwaitExpression(node)) {
      let call = node.expression;
      if (ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === "catch") call = call.expression.expression;
      return isCall(call, "isFeatureEnabled") && isSymbol(call.arguments[0]) ? true : undefined;
    }
    if (ts.isCallExpression(node)) {
      if ((isCall(node, "useFlag") || isCall(node, "useFlagReady") || isCall(node, "useFlagLoaded")) && isSymbol(node.arguments[0])) return true;
      return isCall(node, "Boolean") && node.arguments.length === 1 ? base(node.arguments[0]) : undefined;
    }
    return ts.isElementAccessExpression(node) && isSymbol(node.argumentExpression) ? true : undefined;
  }
  function value(node) {
    if (ts.isParenthesizedExpression(node)) return value(node.expression);
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
      const inner = value(node.operand);
      return inner === undefined ? undefined : !inner;
    }
    if (ts.isBinaryExpression(node) && (node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken || node.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken)) {
      const left = value(node.left), right = value(node.right);
      if (left === undefined || right === undefined) return undefined;
      return node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ? left === right : left !== right;
    }
    return ts.isIdentifier(node) ? (aliases.has(node.text) ? true : undefined) : base(node);
  }
  const collect = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && node.parent?.declarations?.length === 1 &&
        base(node.initializer) === true && ts.isVariableStatement(node.parent.parent)) {
      aliases.add(node.name.text); bindings.push(node.parent.parent);
    }
    ts.forEachChild(node, collect);
  };
  collect(file);
  function isReference(node) {
    const parent = node.parent;
    if ((ts.isPropertyAccessExpression(parent) && parent.name === node) || (ts.isPropertyAssignment(parent) && parent.name === node) ||
        (ts.isJsxAttribute(parent) && parent.name === node)) return false;
    return !ts.isImportSpecifier(parent) && !ts.isExportSpecifier(parent) && !ts.isImportClause(parent) && !ts.isNamespaceImport(parent);
  }
  function needsWrap(node) {
    const parent = node.parent;
    return ts.isBinaryExpression(parent) || ts.isPrefixUnaryExpression(parent) || ts.isAwaitExpression(parent) ||
      (ts.isConditionalExpression(parent) && parent.condition === node) ||
      ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === node);
  }
  function swap(node, kept, wrap) {
    edits.push([node.getStart(file), kept.getStart(file), wrap ? "(" : ""], [kept.getEnd(), node.getEnd(), wrap ? ")" : ""]);
    visit(kept);
  }
  function retain(node, kept) {
    const first = ts.isBlock(kept) ? kept.statements[0] : null;
    if (ts.isBlock(kept) && kept.statements.length === 1 && !ts.isVariableStatement(first) && !ts.isFunctionDeclaration(first)) return swap(node, first, false);
    if (ts.isBlock(kept)) return swap(node, kept, false);
    edits.push([node.getStart(file), kept.getStart(file), "{ "], [kept.getEnd(), node.getEnd(), " }"]);
    visit(kept);
  }
  function visit(node) {
    if (bindings.includes(node)) return;
    const start = node.getStart(file), end = node.getEnd();
    if (ts.isIfStatement(node)) {
      const test = node.expression;
      if (!node.elseStatement && ts.isPrefixUnaryExpression(test) && test.operator === ts.SyntaxKind.ExclamationToken &&
          ts.isIdentifier(test.operand) && aliases.has(test.operand.text) && ts.isReturnStatement(node.thenStatement) && !node.thenStatement.expression) return lineEdit(node);
      const folded = value(test);
      if (folded === undefined) return ts.forEachChild(node, visit);
      const kept = folded ? node.thenStatement : node.elseStatement, discarded = folded ? node.elseStatement : node.thenStatement;
      if (discarded) hoist(discarded);
      if (!kept || (ts.isBlock(kept) && !kept.statements.length)) {
        if (wholeLineSpan(source, start, end)) return lineEdit(node);
        return void edits.push([start, end, "{}"]);
      }
      return !ts.isBlock(kept) && !ts.isIfStatement(kept) ? swap(node, kept, false) : retain(node, kept);
    }
    if (ts.isConditionalExpression(node)) {
      const folded = value(node.condition);
      return folded === undefined ? ts.forEachChild(node, visit) : swap(node, folded ? node.whenTrue : node.whenFalse, needsWrap(node));
    }
    if (ts.isBinaryExpression(node)) {
      if ((node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken || node.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken) && value(node) !== undefined) return void edits.push([start, end, String(value(node))]);
      const isAnd = node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken, isOr = node.operatorToken.kind === ts.SyntaxKind.BarBarToken;
      if ((isAnd || isOr) && value(node.left) !== undefined) return value(node.left) === isAnd ? swap(node, node.right, needsWrap(node)) : void edits.push([start, end, String(value(node.left))]);
      if ((isAnd || isOr) && value(node.right) !== undefined) return value(node.right) === isAnd ? swap(node, node.left, false) : void edits.push([start, end, String(value(node.right))]);
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && HOOKS_WITH_DEPS.has(node.expression.text) && node.arguments.length >= 2 && ts.isArrayLiteralExpression(node.arguments[1])) {
      const elements = node.arguments[1].elements;
      elements.forEach((element, index) => {
        if (!ts.isIdentifier(element) || !aliases.has(element.text)) return;
        const bounds = index < elements.length - 1 ? [element.getStart(file), elements[index + 1].getStart(file)]
          : index > 0 ? [elements[index - 1].getEnd(), element.getEnd()] : [element.getStart(file), element.getEnd()];
        edits.push([...bounds, ""]);
      });
      for (const argument of node.arguments) if (argument !== node.arguments[1]) visit(argument);
      return;
    }
    if (ts.isIdentifier(node) && isReference(node) && aliases.has(node.text)) return void edits.push([start, end, ts.isShorthandPropertyAssignment(node.parent) ? `${node.text}: true` : "true"]);
    if ([ts.isCallExpression, ts.isAwaitExpression, ts.isElementAccessExpression, ts.isParenthesizedExpression, ts.isPrefixUnaryExpression].some((guard) => guard(node)) && value(node) !== undefined) {
      return void edits.push([start, end, String(value(node))]);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  for (const statement of bindings) lineEdit(statement);
  if (blocked) return null;
  let current = applyEdits(source, edits);
  if (current == null) return null;
  for (let pass = 0; pass < 4; pass += 1) {
    const parsed = parseSource(filePath, current, ts);
    if (!parsed) return null;
    const used = new Set();
    const scan = (node) => { if (ts.isIdentifier(node) && isReference(node)) used.add(node.text); ts.forEachChild(node, scan); };
    scan(parsed);
    for (const alias of aliases) if (used.has(alias)) return null;
    const removable = [symbol, "useFlag", "useFlagReady", "useFlagLoaded", "isFeatureEnabled"].filter((name) => !used.has(name)), importEdits = [];
    for (const statement of parsed.statements) {
      const named = ts.isImportDeclaration(statement) && statement.importClause && !statement.importClause.isTypeOnly && statement.importClause.namedBindings;
      if (!named || !ts.isNamedImports(named)) continue;
      const kept = named.elements.filter((element) => !removable.includes(element.name.text));
      if (kept.length === named.elements.length) continue;
      if (!kept.length) {
        const span = wholeLineSpan(current, statement.getStart(parsed), statement.getEnd());
        if (!span) return null;
        importEdits.push([span[0], span[1], ""]);
      } else importEdits.push([named.elements[0].getStart(parsed), named.elements.at(-1).getEnd(), kept.map((element) => element.getText(parsed)).join(", ")]);
    }
    if (!importEdits.length) return finish(current);
    current = applyEdits(current, importEdits);
    if (current == null) return null;
  }
  return finish(current);
}
