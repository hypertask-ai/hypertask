const HOOKS_WITH_DEPS = new Set(["useEffect", "useLayoutEffect", "useMemo", "useCallback"]);
const FLAG_HOOKS = ["useFlag", "useFlagReady", "useFlagLoaded"];
const FLAG_HELPERS = [...FLAG_HOOKS, "isFeatureEnabled", "featureFlagCandidateUserIds"];
const FLAG_MODULE = /^@\/lib\/flags(?:\/|$)/;
const PURE_CALLS = new Set(["Number", "String", "Boolean", "parseInt", "Number.isFinite", "Number.isInteger", "Number.parseInt"]);
const DECLARATIONS = ["isVariableDeclaration", "isParameter", "isBindingElement", "isFunctionDeclaration", "isFunctionExpression", "isClassDeclaration", "isClassExpression"];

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
function statementSpan(source, start, end) {
  const span = wholeLineSpan(source, start, end);
  if (!span || span[0] === 0) return span;
  const previous = source.lastIndexOf("\n", span[0] - 2) + 1;
  return /^[ \t]*\/\/[ \t]*eslint-disable-next-line\b/.test(source.slice(previous, span[0])) ? [previous, span[1]] : span;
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
function dropElements(elements, drop, file) {
  const kept = elements.map((_, index) => index).filter((index) => !drop.has(index));
  if (!kept.length) return null;
  const last = kept.at(-1), edits = [...drop].filter((index) => index < last).map((index) => [elements[index].getStart(file), elements[index + 1].getStart(file), ""]);
  if (last < elements.length - 1) edits.push([elements[last].getEnd(), elements.at(-1).getEnd(), ""]);
  return edits;
}
const strip = (node, ts) => ts.isParenthesizedExpression(node) ? strip(node.expression, ts) : node;
const outermost = (node, ts) => ts.isParenthesizedExpression(node.parent) ? outermost(node.parent, ts) : node;
const isImportCall = (node, ts) => ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0]);
const isFlagModuleImport = (node, ts) => isImportCall(strip(node, ts), ts) && FLAG_MODULE.test(strip(node, ts).arguments[0].text);
const isPromiseAll = (node, ts) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ts.isIdentifier(node.expression.expression) &&
  node.expression.expression.text === "Promise" && node.expression.name.text === "all" && node.arguments.length === 1 && ts.isArrayLiteralExpression(node.arguments[0]);
function isReference(node, ts) {
  const parent = node.parent;
  if (ts.isShorthandPropertyAssignment(parent)) return parent.name === node;
  if (parent.name === node || parent.propertyName === node || (ts.isQualifiedName(parent) && parent.right === node)) return false;
  return !ts.isImportClause(parent) && !ts.isNamespaceImport(parent) && !ts.isExportSpecifier(parent) && !ts.isLabeledStatement(parent) && !ts.isBreakOrContinueStatement(parent);
}
function droppable(node, ts) {
  let safe = true;
  const kind = ts.SyntaxKind;
  const scan = (child) => {
    if (!safe || ts.isFunctionLike(child)) return;
    const updates = (ts.isPrefixUnaryExpression(child) || ts.isPostfixUnaryExpression(child)) && [kind.PlusPlusToken, kind.MinusMinusToken].includes(child.operator);
    const assigns = ts.isBinaryExpression(child) && child.operatorToken.kind >= kind.FirstAssignment && child.operatorToken.kind <= kind.LastAssignment;
    if (ts.isAwaitExpression(child) || ts.isYieldExpression(child) || ts.isNewExpression(child) || ts.isSpreadElement(child) || ts.isTaggedTemplateExpression(child) || updates || assigns ||
        (ts.isCallExpression(child) && !PURE_CALLS.has(child.expression.getText()))) safe = false;
    else ts.forEachChild(child, scan);
  };
  scan(node);
  return safe;
}
function scopeOf(statement, ts) {
  if (statement.declarationList.flags & ts.NodeFlags.BlockScoped) {
    const parent = statement.parent;
    return ts.isCaseClause(parent) || ts.isDefaultClause(parent) ? parent.parent : parent;
  }
  let node = statement.parent;
  while (!ts.isSourceFile(node) && !ts.isFunctionLike(node)) node = node.parent;
  return node;
}
function referencedIn(scope, declared, ts) {
  let found = false;
  const scan = (node) => {
    if (found) return;
    if (ts.isIdentifier(node) && node !== declared && node.text === declared.text && isReference(node, ts)) found = true;
    else ts.forEachChild(node, scan);
  };
  scan(scope);
  return found;
}
function pure(node, ts) {
  const inner = strip(node, ts), kind = ts.SyntaxKind;
  if (ts.isIdentifier(inner) || ts.isLiteralExpression(inner) || [kind.TrueKeyword, kind.FalseKeyword, kind.NullKeyword, kind.ThisKeyword].includes(inner.kind)) return true;
  if (ts.isPropertyAccessExpression(inner) || ts.isTypeOfExpression(inner)) return pure(inner.expression, ts);
  if (ts.isPrefixUnaryExpression(inner)) return [kind.ExclamationToken, kind.MinusToken, kind.PlusToken].includes(inner.operator) && pure(inner.operand, ts);
  return ts.isBinaryExpression(inner) && !(inner.operatorToken.kind >= kind.FirstAssignment && inner.operatorToken.kind <= kind.LastAssignment) && pure(inner.left, ts) && pure(inner.right, ts);
}

export function foldFlagOnExtended(filePath, source, symbol, ts, key) {
  if (!mentions(source, symbol) && !(key && mentions(source, key))) return source;
  let current = source;
  for (let pass = 0; pass < 5; pass += 1) {
    const next = foldOnce(filePath, current, symbol, ts, key);
    if (next === null || next === current) return next;
    current = next;
  }
  return current;
}

function foldOnce(filePath, source, symbol, ts, key) {
  const file = parseSource(filePath, source, ts);
  if (!file) return null;
  const aliases = new Map(), declared = [], references = [], bindings = [], edits = [];
  let blocked = false;
  const isSymbol = (node) => Boolean(node) && ts.isIdentifier(node) && node.text === symbol;
  const isFlagArgument = (node) => isSymbol(node) || (Boolean(node) && Boolean(key) && ts.isStringLiteralLike(node) && node.text === key);
  const calleeName = (call) => {
    if (ts.isIdentifier(call.expression)) return call.expression.text;
    const receiver = ts.isPropertyAccessExpression(call.expression) && strip(call.expression.expression, ts);
    return receiver && ts.isAwaitExpression(receiver) && isFlagModuleImport(receiver.expression, ts) ? call.expression.name.text : undefined;
  };
  const isCall = (node, name) => ts.isCallExpression(node) && calleeName(node) === name;
  const reads = (node, names) => ts.isCallExpression(node) && names.includes(calleeName(node)) && isFlagArgument(node.arguments[0]) &&
    node.arguments.slice(1).every((argument) => droppable(argument, ts));
  const enabledPromise = (node) => {
    let call = strip(node, ts);
    if (ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === "catch") call = strip(call.expression.expression, ts);
    return reads(call, ["isFeatureEnabled"]);
  };
  const isAlias = (node) => ts.isIdentifier(node) && isReference(node, ts) && (aliases.get(node.text) ?? []).some((scope) => scope.pos <= node.pos && node.end <= scope.end);
  const finish = (text) => parseSource(filePath, text, ts) && !mentions(text, symbol) && !(key && mentions(text, key)) ? text : null;
  const lineEdit = (node) => {
    const span = statementSpan(source, node.getStart(file), node.getEnd());
    if (span) edits.push([span[0], span[1], ""]); else blocked = true;
  };
  const hoist = (child) => {
    if (ts.isFunctionLike(child)) return;
    if (ts.isVariableDeclarationList(child) && !(child.flags & ts.NodeFlags.BlockScoped)) blocked = true;
    ts.forEachChild(child, hoist);
  };
  const settlesInAsyncReturn = (node) => {
    const top = outermost(node, ts), parent = top.parent;
    if (!ts.isReturnStatement(parent) && !(ts.isArrowFunction(parent) && parent.body === top)) return false;
    let owner = parent;
    while (owner && !ts.isFunctionLike(owner)) owner = owner.parent;
    return Boolean(owner?.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword));
  };
  function base(node) {
    if (ts.isParenthesizedExpression(node)) return base(node.expression);
    if (ts.isAwaitExpression(node)) return enabledPromise(node.expression) ? true : undefined;
    if (ts.isCallExpression(node)) {
      if (reads(node, FLAG_HOOKS)) return true;
      return isCall(node, "Boolean") && node.arguments.length === 1 ? base(node.arguments[0]) : undefined;
    }
    return ts.isElementAccessExpression(node) && isSymbol(node.argumentExpression) ? true : undefined;
  }
  function operand(node) {
    const inner = strip(node, ts);
    if (inner.kind === ts.SyntaxKind.NullKeyword || (ts.isAwaitExpression(inner) && reads(strip(inner.expression, ts), ["featureFlagCandidateUserIds"]))) return null;
    return value(node);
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
      const left = operand(node.left), right = operand(node.right);
      if (left === undefined || right === undefined) return undefined;
      return node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ? left === right : left !== right;
    }
    if (isCall(node, "Boolean") && node.arguments.length === 1) return value(node.arguments[0]);
    return ts.isIdentifier(node) ? (isAlias(node) ? true : undefined) : base(node);
  }
  const collect = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && node.parent?.declarations?.length === 1 && ts.isVariableStatement(node.parent.parent)) {
      const statement = node.parent.parent;
      if (base(node.initializer) === true) {
        aliases.set(node.name.text, [...(aliases.get(node.name.text) ?? []), scopeOf(statement, ts)]);
        declared.push(node.name); bindings.push(statement);
      } else if (key && node.name.text === symbol && ts.isStringLiteralLike(node.initializer) && node.initializer.text === key &&
          ts.isSourceFile(statement.parent) && node.parent.flags & ts.NodeFlags.Const && !statement.modifiers?.length) bindings.push(statement);
    }
    ts.forEachChild(node, collect);
  };
  collect(file);
  for (const [name, scopes] of aliases) for (const scope of scopes) {
    const scan = (node) => {
      if (ts.isIdentifier(node) && node.text === name && !declared.includes(node)) {
        if (isReference(node, ts)) references.push(node);
        else if (node.parent.name === node && DECLARATIONS.some((guard) => ts[guard](node.parent))) blocked = true;
      }
      ts.forEachChild(node, scan);
    };
    scan(scope);
  }
  if (blocked) return null;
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
          isAlias(test.operand) && ts.isReturnStatement(node.thenStatement) && !node.thenStatement.expression) return lineEdit(node);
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
      if (folded !== undefined) return swap(node, folded ? node.whenTrue : node.whenFalse, needsWrap(node));
      const branch = value(node.whenTrue);
      if (branch !== undefined && branch === value(node.whenFalse) && pure(node.condition, ts)) return void edits.push([start, end, String(branch)]);
      return ts.forEachChild(node, visit);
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
        if (!isAlias(element)) return;
        const bounds = index < elements.length - 1 ? [element.getStart(file), elements[index + 1].getStart(file)]
          : index > 0 ? [elements[index - 1].getEnd(), element.getEnd()] : [element.getStart(file), element.getEnd()];
        edits.push([...bounds, ""]);
      });
      for (const argument of node.arguments) if (argument !== node.arguments[1]) visit(argument);
      return;
    }
    if (isAlias(node)) return void edits.push([start, end, ts.isShorthandPropertyAssignment(node.parent) ? `${node.text}: true` : "true"]);
    if (ts.isCallExpression(node) && enabledPromise(node)) return void edits.push([start, end, settlesInAsyncReturn(node) ? "true" : "Promise.resolve(true)"]);
    if ([ts.isCallExpression, ts.isAwaitExpression, ts.isElementAccessExpression, ts.isParenthesizedExpression, ts.isPrefixUnaryExpression].some((guard) => guard(node)) && value(node) !== undefined) {
      return void edits.push([start, end, String(value(node))]);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  for (const statement of bindings) lineEdit(statement);
  if (blocked || references.some((reference) => !edits.some(([start, end]) => start <= reference.getStart(file) && reference.getEnd() <= end))) return null;
  let current = applyEdits(source, edits);
  if (current == null) return null;
  for (let pass = 0; pass < 6; pass += 1) {
    const parsed = parseSource(filePath, current, ts);
    if (!parsed) return null;
    const used = new Set(), cleanup = [], names = [symbol, ...FLAG_HELPERS];
    let failed = false;
    const scan = (node) => { if (ts.isIdentifier(node) && isReference(node, ts)) used.add(node.text); ts.forEachChild(node, scan); };
    scan(parsed);
    const removeStatement = (statement) => {
      const span = statementSpan(current, statement.getStart(parsed), statement.getEnd());
      if (span) cleanup.push([span[0], span[1], ""]); else failed = true;
    };
    const removable = names.filter((name) => !used.has(name));
    for (const statement of parsed.statements) {
      const named = ts.isImportDeclaration(statement) && statement.importClause && !statement.importClause.isTypeOnly && statement.importClause.namedBindings;
      if (!named || !ts.isNamedImports(named)) continue;
      const kept = named.elements.filter((element) => !removable.includes(element.name.text));
      if (kept.length === named.elements.length) continue;
      if (!kept.length) removeStatement(statement);
      else cleanup.push([named.elements[0].getStart(parsed), named.elements.at(-1).getEnd(), kept.map((element) => element.getText(parsed)).join(", ")]);
    }
    const prune = (pattern, scope) => new Set(pattern.elements.flatMap((element, index) => !element.propertyName && !element.dotDotDotToken && !element.initializer &&
      ts.isIdentifier(element.name) && names.includes(element.name.text) && !referencedIn(scope, element.name, ts) ? [index] : []));
    const pruneDynamic = (statement) => {
      const declaration = statement.declarationList.declarations.length === 1 ? statement.declarationList.declarations[0] : null;
      const awaited = declaration?.initializer && strip(declaration.initializer, ts);
      if (!awaited || !ts.isAwaitExpression(awaited)) return;
      const loader = strip(awaited.expression, ts), scope = scopeOf(statement, ts);
      if (isFlagModuleImport(loader, ts) && ts.isObjectBindingPattern(declaration.name)) {
        const drop = prune(declaration.name, scope);
        if (!drop.size) return;
        const removals = dropElements([...declaration.name.elements], drop, parsed);
        return void (removals ? cleanup.push(...removals) : removeStatement(statement));
      }
      if (!isPromiseAll(loader, ts) || !ts.isArrayBindingPattern(declaration.name)) return;
      const modules = [...loader.arguments[0].elements], slots = [...declaration.name.elements];
      if (modules.length !== slots.length || !modules.every((module) => isImportCall(module, ts)) ||
          !slots.every((slot) => ts.isBindingElement(slot) && ts.isObjectBindingPattern(slot.name) && !slot.initializer && !slot.dotDotDotToken)) return;
      const emptied = new Set(), inner = [];
      slots.forEach((slot, index) => {
        const drop = prune(slot.name, scope);
        if (!drop.size) return;
        const removals = dropElements([...slot.name.elements], drop, parsed);
        if (removals) inner.push(...removals); else if (isFlagModuleImport(modules[index], ts)) emptied.add(index);
      });
      if (emptied.size === slots.length) return removeStatement(statement);
      cleanup.push(...inner);
      if (emptied.size) cleanup.push(...dropElements(slots, emptied, parsed), ...dropElements(modules, emptied, parsed));
    };
    const pruneLoader = (call) => {
      const callback = call.arguments[0], parameter = callback?.parameters?.[0];
      if (!callback || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) || callback.parameters.length !== 1 ||
          !ts.isObjectBindingPattern(parameter.name) || parameter.initializer || parameter.dotDotDotToken || parameter.type) return;
      const drop = prune(parameter.name, callback);
      if (!drop.size) return;
      const removals = dropElements([...parameter.name.elements], drop, parsed);
      cleanup.push(...(removals ?? [[parameter.getStart(parsed), parameter.getEnd(), ""]]));
    };
    const walk = (node) => {
      if (ts.isVariableStatement(node)) pruneDynamic(node);
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "then" && isFlagModuleImport(node.expression.expression, ts)) pruneLoader(node);
      ts.forEachChild(node, walk);
    };
    walk(parsed);
    if (failed) return null;
    if (!cleanup.length) return finish(current);
    current = applyEdits(current, cleanup);
    if (current == null) return null;
  }
  return finish(current);
}
