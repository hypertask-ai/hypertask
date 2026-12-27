const HOOKS_WITH_DEPS = new Set(["useEffect", "useLayoutEffect", "useMemo", "useCallback"]);
const FLAG_HOOKS = ["useFlag", "useFlagReady", "useFlagLoaded"];
const LOAD_HOOKS = ["useFlagReady", "useFlagLoaded"];
const NO_CANDIDATES = Symbol("no candidates");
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
function dedupeNestedCleanupEdits(edits) {
  const deletions = edits.filter(([, , text]) => text === ""), seen = new Set();
  return edits.filter(([start, end, text]) => {
    const key = `${start}:${end}:${text}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return !deletions.some(([outerStart, outerEnd]) => outerStart <= start && end <= outerEnd && (outerStart < start || end < outerEnd));
  });
}
function dropElements(elements, drop, file) {
  const kept = elements.map((_, index) => index).filter((index) => !drop.has(index));
  if (!kept.length) return null;
  const last = kept.at(-1), edits = [...drop].filter((index) => index < last).map((index) => [elements[index].getStart(file), elements[index + 1].getStart(file), ""]);
  if (last < elements.length - 1) edits.push([elements[last].getEnd(), elements.at(-1).getEnd(), ""]);
  return edits;
}
function assignsTo(node, ts, deep) {
  let top = node;
  while (ts.isParenthesizedExpression(top.parent) || (deep && (ts.isPropertyAccessExpression(top.parent) || ts.isElementAccessExpression(top.parent)) && top.parent.expression === top)) top = top.parent;
  const parent = top.parent;
  return ts.isBinaryExpression(parent) && parent.left === top && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
}
function referencesIn(scope, ts, deep) {
  const names = new Set();
  const scan = (node) => {
    if (ts.isIdentifier(node) && isReference(node, ts) && !assignsTo(node, ts, deep)) names.add(node.text);
    ts.forEachChild(node, scan);
  };
  scan(scope);
  return names;
}
const strip = (node, ts) => ts.isParenthesizedExpression(node) ? strip(node.expression, ts) : node;
function exitsEarly(statement, ts) {
  const inner = strip(statement, ts);
  if (ts.isReturnStatement(inner) || ts.isThrowStatement(inner)) return true;
  if (ts.isBlock(inner)) return Boolean(inner.statements.length) && exitsEarly(inner.statements.at(-1), ts);
  if (ts.isIfStatement(inner)) return Boolean(inner.elseStatement) && exitsEarly(inner.thenStatement, ts) && exitsEarly(inner.elseStatement, ts);
  return ts.isTryStatement(inner) && exitsEarly(inner.tryBlock, ts) && (!inner.catchClause || exitsEarly(inner.catchClause.block, ts));
}
function declaresHoisted(node, ts) {
  let found = false;
  const scan = (child) => {
    if (found || ts.isFunctionLike(child)) return;
    if (ts.isFunctionDeclaration(child) || (ts.isVariableDeclarationList(child) && !(child.flags & ts.NodeFlags.BlockScoped))) found = true;
    else ts.forEachChild(child, scan);
  };
  scan(node);
  return found;
}
function pruneUnreachable(filePath, source, ts) {
  let current = source;
  for (let pass = 0; pass < 6; pass += 1) {
    const file = parseSource(filePath, current, ts);
    if (!file) return null;
    const edits = [];
    const walkBlock = (block) => {
      const statements = [...block.statements];
      const stop = statements.findIndex((statement) => exitsEarly(statement, ts));
      const dead = stop < 0 ? [] : statements.slice(stop + 1);
      const spans = dead.map((statement) => statementSpan(current, statement.getStart(file), statement.getEnd()));
      const head = stop < 0 ? null : statementSpan(current, statements[stop].getStart(file), statements[stop].getEnd());
      if (!dead.length || !head || spans.some((span) => !span) || dead.some((statement) => declaresHoisted(statement, ts))) {
        ts.forEachChild(block, walk);
        return;
      }
      edits.push([head[1], spans.at(-1)[1], ""]);
      for (const statement of statements.slice(0, stop + 1)) walk(statement);
    };
    const walk = (node) => ts.isBlock(node) ? walkBlock(node) : ts.forEachChild(node, walk);
    walk(file);
    if (!edits.length) return current;
    current = applyEdits(current, edits);
    if (current == null) return null;
  }
  return current;
}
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
const isFlagSnapshotRead = (node, ts) => {
  const call = ts.isAwaitExpression(node) ? strip(node.expression, ts) : null;
  return Boolean(call) && ts.isCallExpression(call) && ts.isIdentifier(call.expression) && call.expression.text === "featureFlagsForUser" && call.arguments.every((argument) => droppable(argument, ts));
};
function droppable(node, ts, allowed = () => false) {
  let safe = true;
  const kind = ts.SyntaxKind;
  const scan = (child) => {
    if (!safe || ts.isFunctionLike(child) || allowed(child, ts)) return;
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

function staticKey(property, ts) {
  if (ts.isShorthandPropertyAssignment(property)) return property.name.text;
  if (!ts.isPropertyAssignment(property) && !ts.isMethodDeclaration(property)) return null;
  const named = ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name) || ts.isNumericLiteral(property.name);
  return named && property.name.text !== "__proto__" ? property.name.text : null;
}
const unwrapConst = (node, ts) => ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node) ? unwrapConst(node.expression, ts) : node;

function flagHelperExports(helperPath, helperSource, ts) {
  const file = parseSource(helperPath, helperSource, ts);
  if (!file) return null;
  const imported = new Set(), symbols = new Set(), maps = new Map();
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!FLAG_MODULE.test(statement.moduleSpecifier.text) || statement.importClause?.name || !bindings || !ts.isNamedImports(bindings)) return null;
    for (const element of bindings.elements) {
      if (element.propertyName) return null;
      imported.add(element.name.text);
    }
  }
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement)) continue;
    if (ts.isExportDeclaration(statement)) {
      if (!statement.exportClause || !ts.isNamedExports(statement.exportClause)) return null;
      if (statement.moduleSpecifier && !FLAG_MODULE.test(statement.moduleSpecifier.text)) return null;
      for (const element of statement.exportClause.elements) {
        if (element.propertyName || (!statement.moduleSpecifier && !imported.has(element.name.text))) return null;
        symbols.add(element.name.text);
      }
      continue;
    }
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const) ||
        statement.modifiers?.length !== 1 || statement.modifiers[0].kind !== ts.SyntaxKind.ExportKeyword) return null;
    for (const declaration of statement.declarationList.declarations) {
      const literal = declaration.initializer && unwrapConst(declaration.initializer, ts);
      if (!ts.isIdentifier(declaration.name) || !literal || !ts.isObjectLiteralExpression(literal)) return null;
      const entries = new Map();
      for (const property of literal.properties) {
        const name = staticKey(property, ts);
        const symbol = ts.isPropertyAssignment(property) ? property.initializer : property.name;
        if (name === null || !ts.isIdentifier(property.name) || entries.has(name) || !ts.isIdentifier(symbol) || !imported.has(symbol.text)) return null;
        entries.set(name, symbol.text);
      }
      maps.set(declaration.name.text, entries);
    }
  }
  return symbols.size || maps.size ? { symbols, maps } : null;
}

export function inlineFlagHelper(filePath, source, helperPath, helperSource, isHelperSpecifier, ts) {
  const helper = flagHelperExports(helperPath, helperSource, ts);
  if (!helper) return source;
  const file = parseSource(filePath, source, ts);
  if (!file) return null;
  const imports = file.statements.filter((statement) => ts.isImportDeclaration(statement) && isHelperSpecifier(statement.moduleSpecifier.text));
  if (!imports.length) return source;
  const clause = imports[0].importClause, bindings = clause?.namedBindings;
  if (imports.length !== 1 || clause?.name || !bindings || !ts.isNamedImports(bindings) || !bindings.elements.length) return null;
  const identifiers = [];
  const scan = (node) => {
    if (ts.isIdentifier(node)) identifiers.push(node);
    ts.forEachChild(node, scan);
  };
  scan(file);
  const declarationsOf = (name) => identifiers.filter((node) => node.text === name && node.parent.name === node && DECLARATIONS.some((guard) => ts[guard](node.parent)));
  const needed = new Set(), edits = [];
  for (const element of bindings.elements) {
    const name = element.name.text, entries = helper.maps.get(name);
    if (element.propertyName || declarationsOf(name).length) return null;
    if (!entries) {
      if (!helper.symbols.has(name)) return null;
      needed.add(name);
      continue;
    }
    const uses = identifiers.filter((node) => node.text === name && isReference(node, ts));
    const spreads = uses.filter((node) => ts.isSpreadAssignment(node.parent));
    if (spreads.length > 1) return null;
    let host = null;
    if (spreads.length) {
      const spread = spreads[0].parent, literal = spread.parent, declaration = literal.parent;
      const statement = ts.isVariableDeclaration(declaration) ? declaration.parent.parent : null;
      if (!statement || !ts.isVariableStatement(statement) || !ts.isSourceFile(statement.parent) || statement.modifiers?.length ||
          !(statement.declarationList.flags & ts.NodeFlags.Const) || !ts.isIdentifier(declaration.name) || declarationsOf(declaration.name.text).length !== 1 ||
          literal.properties.some((property) => property !== spread && (staticKey(property, ts) === null || entries.has(staticKey(property, ts))))) return null;
      host = declaration.name.text;
      for (const symbol of entries.values()) needed.add(symbol);
      edits.push([spread.getStart(file), spread.getEnd(), [...entries].map(([key, symbol]) => `${key}: ${symbol}`).join(", ")]);
    }
    for (const use of uses) {
      if (use === spreads[0]) continue;
      const access = use.parent;
      if (!ts.isPropertyAccessExpression(access) || access.expression !== use || !entries.has(access.name.text)) return null;
      const symbol = entries.get(access.name.text);
      needed.add(symbol);
      edits.push([access.getStart(file), access.getEnd(), host ? `${host}.${access.name.text}` : symbol]);
    }
  }
  edits.push([bindings.elements[0].getStart(file), bindings.elements.at(-1).getEnd(), [...needed].join(", ")]);
  return applyEdits(source, edits);
}

export function foldFlagOnExtended(filePath, source, symbol, ts, key) {
  return foldFlagExtended(filePath, source, symbol, ts, key, true);
}

export function foldFlagOffExtended(filePath, source, symbol, ts, key) {
  return foldFlagExtended(filePath, source, symbol, ts, key, false);
}

function foldFlagExtended(filePath, source, symbol, ts, key, target) {
  if (!mentions(source, symbol) && !(key && mentions(source, key))) return source;
  let current = source;
  for (let pass = 0; pass < 5; pass += 1) {
    const next = foldOnce(filePath, current, symbol, ts, key, target);
    if (next === null || next === current) return next;
    current = next;
  }
  return current;
}

function foldOnce(filePath, source, symbol, ts, key, target) {
  const file = parseSource(filePath, source, ts);
  if (!file) return null;
  const aliases = new Map(), declared = [], references = [], edits = [], objectMaps = new Map(), dropped = new Set(), paramReaders = new Map(), readers = new Set(), conditionals = new Map(), foldedConditionals = new Set(), emptiedMaps = new Set();
  let bindings = [], blocked = false;
  const before = referencesIn(file, ts);
  const isSymbol = (node) => Boolean(node) && ts.isIdentifier(node) && node.text === symbol;
  const isFlagArgument = (node) => isSymbol(node) || (Boolean(node) && Boolean(key) && ts.isStringLiteralLike(node) && node.text === key);
  const checksFlag = (node) => {
    let found = false;
    const scan = (child) => {
      if (found) return;
      if (ts.isCallExpression(child) && ts.isIdentifier(child.expression) && child.expression.text === "isFeatureEnabled") found = true;
      if (ts.isBinaryExpression(child) && child.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken && child.right.kind === ts.SyntaxKind.TrueKeyword && ts.isElementAccessExpression(strip(child.left, ts))) found = true;
      if (!found) ts.forEachChild(child, scan);
    };
    scan(node);
    return found;
  };
  const collectReaders = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const initializer = strip(node.initializer, ts);
      if ((ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer)) && checksFlag(initializer)) readers.add(node.name.text);
    }
    if (ts.isFunctionDeclaration(node) && node.name && checksFlag(node)) readers.add(node.name.text);
    if (ts.isParameter(node) && ts.isIdentifier(node.name) && node.initializer) {
      const initializer = strip(node.initializer, ts);
      if (ts.isIdentifier(initializer) && FLAG_HELPERS.includes(initializer.text)) paramReaders.set(node.name.text, initializer.text);
    }
    ts.forEachChild(node, collectReaders);
  };
  collectReaders(file);
  const calleeName = (call) => {
    if (ts.isIdentifier(call.expression)) return paramReaders.get(call.expression.text) ?? (readers.has(call.expression.text) ? "enabled" : call.expression.text);
    const receiver = ts.isPropertyAccessExpression(call.expression) && strip(call.expression.expression, ts);
    return receiver && ts.isAwaitExpression(receiver) && isFlagModuleImport(receiver.expression, ts) ? call.expression.name.text : undefined;
  };
  const isCall = (node, name) => ts.isCallExpression(node) && calleeName(node) === name;
  const objectFlag = (node) => {
    const inner = strip(node, ts);
    if (!ts.isPropertyAccessExpression(inner) || !ts.isIdentifier(inner.expression)) return false;
    const property = objectMaps.get(inner.expression.text)?.properties.get(inner.name.text);
    if (!property) return false;
    dropped.add(property);
    return true;
  };
  const flagArgument = (node) => Boolean(node) && (isFlagArgument(node) || objectFlag(node));
  const reads = (node, names) => ts.isCallExpression(node) && names.includes(calleeName(node)) && flagArgument(node.arguments[0]) &&
    node.arguments.slice(1).every((argument) => droppable(argument, ts));
  const chainedLoader = (node) => {
    const inner = strip(node, ts);
    if (!ts.isCallExpression(inner) || !ts.isPropertyAccessExpression(inner.expression) || inner.expression.name.text !== "then") return false;
    const loader = strip(inner.expression.expression, ts), callback = inner.arguments[0];
    if (!isImportCall(loader, ts) || inner.arguments.length !== 1 || !callback || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) return false;
    const body = strip(callback.body, ts);
    if (!ts.isBlock(body)) return reads(body, ["isFeatureEnabled"]) || chainedLoader(body);
    const tail = body.statements.at(-1);
    if (!tail || !ts.isReturnStatement(tail) || !tail.expression) return false;
    const settled = strip(tail.expression, ts);
    return reads(settled, ["isFeatureEnabled"]) || chainedLoader(settled);
  };
  const enabledPromise = (node) => {
    let call = strip(node, ts);
    if (ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === "catch") call = strip(call.expression.expression, ts);
    return reads(call, ["isFeatureEnabled"]) || chainedLoader(call);
  };
  const aliasValue = (node) => ts.isIdentifier(node) && isReference(node, ts)
    ? (aliases.get(node.text) ?? []).find(({ scope }) => scope.pos <= node.pos && node.end <= scope.end)?.value
    : undefined;
  const isAlias = (node) => aliasValue(node) !== undefined;
  const finish = (text) => parseSource(filePath, text, ts) && !mentions(text, symbol) && !(key && mentions(text, key)) && ![...emptiedMaps].some((name) => mentions(text, name)) ? text : null;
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
  const conditionalOther = (node) => {
    const inner = strip(node, ts);
    if (!ts.isConditionalExpression(inner)) return null;
    const whenTrue = strip(inner.whenTrue, ts), whenFalse = strip(inner.whenFalse, ts);
    if (isSymbol(whenTrue) && !isSymbol(whenFalse)) return { condition: inner.condition, other: whenFalse, symbolFirst: true };
    if (isSymbol(whenFalse) && !isSymbol(whenTrue)) return { condition: inner.condition, other: whenTrue, symbolFirst: false };
    return null;
  };
  const simple = (text) => /^[A-Za-z_$][\w$.]*$/.test(text);
  const negated = (text) => simple(text) ? `!${text}` : `!(${text})`;
  const conditionText = (entry) => {
    const condition = entry.condition.getText(file);
    return simple(condition) ? condition : `(${condition})`;
  };
  const combineValue = (entry, other) => {
    const condition = conditionText(entry), inverse = negated(entry.condition.getText(file));
    return target
      ? (entry.symbolFirst ? `${condition} || ${other}` : `${inverse} || ${other}`)
      : (entry.symbolFirst ? `${inverse} && ${other}` : `${condition} && ${other}`);
  };
  const combineHook = (entry, hook, folded) => {
    const condition = conditionText(entry), inverse = negated(entry.condition.getText(file));
    return folded
      ? (entry.symbolFirst ? `${hook} || ${condition}` : `${hook} || ${inverse}`)
      : (entry.symbolFirst ? `${hook} && ${inverse}` : `${hook} && ${condition}`);
  };
  function base(node) {
    if (ts.isParenthesizedExpression(node)) return base(node.expression);
    if (ts.isAwaitExpression(node)) return enabledPromise(node.expression) ? target : undefined;
    if (ts.isCallExpression(node)) {
      if (reads(node, LOAD_HOOKS)) return true;
      if (reads(node, ["useFlag", "enabled"])) return target;
      return isCall(node, "Boolean") && node.arguments.length === 1 ? base(node.arguments[0]) : undefined;
    }
    return ts.isElementAccessExpression(node) && isSymbol(node.argumentExpression) ? target : undefined;
  }
  function operand(node) {
    const inner = strip(node, ts);
    if (inner.kind === ts.SyntaxKind.NullKeyword) return null;
    if (ts.isAwaitExpression(inner) && reads(strip(inner.expression, ts), ["featureFlagCandidateUserIds"])) return target ? null : NO_CANDIDATES;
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
    return ts.isIdentifier(node) ? aliasValue(node) : base(node);
  }
  const collect = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && node.parent?.declarations?.length === 1 && ts.isVariableStatement(node.parent.parent)) {
      const statement = node.parent.parent, object = strip(node.initializer, ts);
      const conditional = conditionalOther(node.initializer);
      if (conditional && node.parent.flags & ts.NodeFlags.Const) conditionals.set(node.name.text, { ...conditional, statement });
      const folded = base(node.initializer);
      if (folded !== undefined) {
        aliases.set(node.name.text, [...(aliases.get(node.name.text) ?? []), { scope: scopeOf(statement, ts), value: folded }]);
        declared.push(node.name); bindings.push({ statement, name: node.name.text });
      } else if (key && node.name.text === symbol && ts.isStringLiteralLike(node.initializer) && node.initializer.text === key &&
          ts.isSourceFile(statement.parent) && node.parent.flags & ts.NodeFlags.Const && !statement.modifiers?.length) bindings.push({ statement, name: node.name.text });
      if (ts.isObjectLiteralExpression(object) && node.parent.flags & ts.NodeFlags.Const && !statement.modifiers?.length) {
        const properties = new Map();
        for (const property of object.properties) {
          if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) && isFlagArgument(strip(property.initializer, ts))) properties.set(property.name.text, property);
        }
        if (properties.size) objectMaps.set(node.name.text, { literal: object, properties });
      }
    }
    ts.forEachChild(node, collect);
  };
  collect(file);
  for (const [name, entry] of [...conditionals]) {
    const found = [];
    const scan = (node) => {
      if (ts.isIdentifier(node) && node.text === name && isReference(node, ts)) found.push(node);
      ts.forEachChild(node, scan);
    };
    scan(file);
    const call = found.length === 1 ? found[0].parent : null;
    if (!call || !ts.isCallExpression(call) || !isCall(call, "isFeatureEnabled") || call.arguments[0] !== found[0]) conditionals.delete(name);
  }
  const shadowed = new Set();
  for (const [name, entries] of aliases) for (const { scope } of entries) {
    const scan = (node) => {
      if (ts.isIdentifier(node) && node.text === name && !declared.includes(node) && node.parent.name === node && DECLARATIONS.some((guard) => ts[guard](node.parent)) && !isReference(node, ts)) shadowed.add(name);
      ts.forEachChild(node, scan);
    };
    scan(scope);
  }
  for (const name of shadowed) aliases.delete(name);
  if (shadowed.size) bindings = bindings.filter((binding) => !shadowed.has(binding.name));
  for (const [name, entries] of aliases) for (const { scope } of entries) {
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
  const awaitedInside = (node) => {
    let found = null;
    const scan = (child) => {
      if (found) return;
      if (ts.isAwaitExpression(child)) { found = child.expression; return; }
      if (!ts.isFunctionLike(child)) ts.forEachChild(child, scan);
    };
    scan(node);
    return found;
  };
  function preserveAwaitedArguments(node) {
    const expression = node.expression && strip(node.expression, ts);
    const condition = expression && ts.isConditionalExpression(expression) ? strip(expression.condition, ts) : null;
    const call = condition && ts.isAwaitExpression(condition) ? strip(condition.expression, ts) : null;
    if (!call || !isCall(call, "isFeatureEnabled") || !flagArgument(call.arguments[0]) || !ts.isBlock(node.parent)) return false;
    const preserved = [];
    for (const argument of call.arguments.slice(1)) {
      if (droppable(argument, ts)) continue;
      const awaited = awaitedInside(argument);
      if (!awaited) return false;
      preserved.push(`await ${awaited.getText(file)};`);
    }
    const start = node.getStart(file), end = node.getEnd();
    const indent = source.slice(source.lastIndexOf("\n", start - 1) + 1, start);
    edits.push([start, end, [...preserved, `return ${(target ? expression.whenTrue : expression.whenFalse).getText(file)};`].join(`\n${indent}`)]);
    return true;
  }
  function foldedSpread(property) {
    if (!ts.isSpreadAssignment(property)) return null;
    const inner = strip(property.expression, ts);
    let kept = null;
    if (ts.isConditionalExpression(inner)) {
      const folded = value(inner.condition);
      if (folded !== undefined) kept = folded ? inner.whenTrue : inner.whenFalse;
    } else if (ts.isBinaryExpression(inner) && inner.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && value(inner.left) === true) kept = inner.right;
    const literal = kept && strip(kept, ts);
    if (!literal || !ts.isObjectLiteralExpression(literal)) return null;
    return literal.properties.every((entry) => ts.isSpreadAssignment(entry) || (!ts.isMethodDeclaration(entry) && staticKey(entry, ts) !== null)) ? literal : null;
  }
  function flattenSpreads(node) {
    const elements = [...node.properties], literals = elements.map(foldedSpread);
    if (!literals.some(Boolean)) return false;
    const entries = elements.flatMap((element, index) => literals[index]
      ? literals[index].properties.map((property) => ({ property, flattened: true }))
      : [{ property: element, flattened: false }]);
    const later = new Map(), overwritten = new Set();
    for (const { property, flattened } of entries.reverse()) {
      const name = staticKey(property, ts);
      if (name === null) continue;
      if (later.has(name) && (flattened || later.get(name))) overwritten.add(property);
      later.set(name, flattened || later.get(name) === true);
    }
    if ([...overwritten].some((property) => ts.isPropertyAssignment(property) && !droppable(property.initializer, ts))) return false;
    const drop = new Set(elements.flatMap((element, index) =>
      (literals[index] ? literals[index].properties.every((property) => overwritten.has(property)) : overwritten.has(element)) ? [index] : []));
    if (drop.size === elements.length) {
      edits.push([node.getStart(file), node.getEnd(), "{}"]);
      return true;
    }
    if (drop.size) edits.push(...dropElements(elements, drop, file));
    elements.forEach((element, index) => {
      if (drop.has(index)) return;
      if (!literals[index]) return void visit(element);
      const properties = [...literals[index].properties];
      const kept = properties.map((_, position) => position).filter((position) => !overwritten.has(properties[position]));
      edits.push([element.getStart(file), properties[kept[0]].getStart(file), ""], [properties[kept.at(-1)].getEnd(), element.getEnd(), ""]);
      for (let position = kept[0]; position < kept.at(-1); position += 1) {
        if (overwritten.has(properties[position])) edits.push([properties[position].getStart(file), properties[position + 1].getStart(file), ""]);
      }
      for (const position of kept) visit(properties[position]);
    });
    return true;
  }
  function visit(node) {
    if (bindings.some((binding) => binding.statement === node)) return;
    if (ts.isObjectLiteralExpression(node) && flattenSpreads(node)) return;
    const start = node.getStart(file), end = node.getEnd();
    if (ts.isReturnStatement(node) && preserveAwaitedArguments(node)) return;
    if (ts.isIfStatement(node)) {
      const test = node.expression;
      if (!node.elseStatement && ts.isPrefixUnaryExpression(test) && test.operator === ts.SyntaxKind.ExclamationToken &&
          aliasValue(test.operand) === true && ts.isReturnStatement(node.thenStatement) && !node.thenStatement.expression) return lineEdit(node);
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
      if (folded !== undefined) {
        const kept = folded ? node.whenTrue : node.whenFalse;
        return swap(node, kept, needsWrap(node) || (ts.isArrowFunction(node.parent) && node.parent.body === node && ts.isObjectLiteralExpression(strip(kept, ts))));
      }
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
    if (ts.isAwaitExpression(node)) {
      const call = strip(node.expression, ts);
      const argument = ts.isCallExpression(call) && isCall(call, "isFeatureEnabled") && call.arguments.length ? strip(call.arguments[0], ts) : null;
      const entry = argument && ts.isIdentifier(argument) ? conditionals.get(argument.text) : null;
      if (entry) {
        const rest = call.arguments.slice(1).map((item) => item.getText(file)).join(", ");
        const enabled = `await isFeatureEnabled(${entry.other.getText(file)}${rest ? `, ${rest}` : ""})`;
        edits.push([start, end, `(${combineValue(entry, enabled)})`]);
        foldedConditionals.add(entry);
        return;
      }
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && FLAG_HOOKS.includes(node.expression.text) && node.arguments.length === 1) {
      const entry = conditionalOther(node.arguments[0]);
      if (entry) return void edits.push([start, end, `(${combineHook(entry, `${node.expression.text}(${entry.other.getText(file)})`, LOAD_HOOKS.includes(node.expression.text) || target)})`]);
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && HOOKS_WITH_DEPS.has(node.expression.text) && node.arguments.length >= 2 && ts.isArrayLiteralExpression(node.arguments[1])) {
      const elements = [...node.arguments[1].elements], drop = new Set(elements.flatMap((element, index) => isAlias(element) ? [index] : []));
      if (drop.size) edits.push(...(dropElements(elements, drop, file) ?? [[elements[0].getStart(file), elements.at(-1).getEnd(), ""]]));
      for (const argument of node.arguments) if (argument !== node.arguments[1]) visit(argument);
      return;
    }
    if (ts.isJsxExpression(node) && !target && node.expression && !ts.isJsxAttribute(node.parent)) {
      const expression = strip(node.expression, ts);
      if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && value(expression.left) === false) {
        const span = wholeLineSpan(source, start, end);
        return void edits.push(span ? [span[0], span[1], ""] : [start, end, ""]);
      }
    }
    if (isAlias(node)) return void edits.push([start, end, ts.isShorthandPropertyAssignment(node.parent) ? `${node.text}: ${aliasValue(node)}` : String(aliasValue(node))]);
    if (ts.isCallExpression(node) && enabledPromise(node)) return void edits.push([start, end, settlesInAsyncReturn(node) ? String(target) : `Promise.resolve(${target})`]);
    if ([ts.isCallExpression, ts.isAwaitExpression, ts.isElementAccessExpression, ts.isParenthesizedExpression, ts.isPrefixUnaryExpression].some((guard) => guard(node)) && value(node) !== undefined) {
      return void edits.push([start, end, String(value(node))]);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  for (const [name, entry] of objectMaps) {
    const elements = [...entry.literal.properties];
    const drop = new Set(elements.flatMap((element, index) => dropped.has(element) ? [index] : []));
    if (!drop.size) continue;
    const removals = dropElements(elements, drop, file);
    if (!removals) emptiedMaps.add(name);
    edits.push(...(removals ?? [[entry.literal.getStart(file), entry.literal.getEnd(), "{}"]]));
  }
  for (const binding of bindings) lineEdit(binding.statement);
  for (const entry of foldedConditionals) lineEdit(entry.statement);
  if (blocked || references.some((reference) => !edits.some(([start, end]) => start <= reference.getStart(file) && reference.getEnd() <= end))) return null;
  let current = applyEdits(source, edits);
  if (current == null) return null;
  current = pruneUnreachable(filePath, current, ts);
  if (current == null) return null;
  const hooksBefore = [];
  const collectHookDeps = (node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && HOOKS_WITH_DEPS.has(node.expression.text) && node.arguments.length >= 2 && ts.isArrayLiteralExpression(node.arguments[1])) {
      hooksBefore.push({ body: referencesIn(node.arguments[0], ts), deps: node.arguments[1].elements.map((element) => ts.isIdentifier(element) ? element.text : null) });
    }
    ts.forEachChild(node, collectHookDeps);
  };
  collectHookDeps(file);
  for (let pass = 0; pass < 6; pass += 1) {
    const parsed = parseSource(filePath, current, ts);
    if (!parsed) return null;
    const cleanup = [], names = [symbol, ...FLAG_HELPERS];
    let failed = false;
    const used = referencesIn(parsed, ts), read = referencesIn(parsed, ts, true);
    const removeStatement = (statement) => {
      const span = statementSpan(current, statement.getStart(parsed), statement.getEnd());
      if (span) cleanup.push([span[0], span[1], ""]); else failed = true;
    };
    const removable = [...new Set([...names, ...before])].filter((name) => !used.has(name));
    for (const statement of parsed.statements) {
      if (!ts.isImportDeclaration(statement) || !statement.importClause) continue;
      const clause = statement.importClause, bindings = clause.namedBindings;
      if (bindings && !ts.isNamedImports(bindings)) continue;
      const defaultKept = clause.name && removable.includes(clause.name.text) ? null : clause.name;
      const kept = bindings ? bindings.elements.filter((element) => !removable.includes(element.name.text)) : null;
      if ((!kept || kept.length === bindings.elements.length) && defaultKept === clause.name) continue;
      if (!kept?.length && !defaultKept) { removeStatement(statement); continue; }
      if (!kept?.length) { cleanup.push([clause.name.getEnd(), statement.moduleSpecifier.getStart(parsed), ""]); continue; }
      cleanup.push([bindings.elements[0].getStart(parsed), bindings.elements.at(-1).getEnd(), kept.map((element) => element.getText(parsed)).join(", ")]);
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
    const hookDeps = [];
    const walk = (node) => {
      if (ts.isVariableStatement(node)) pruneDynamic(node);
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && HOOKS_WITH_DEPS.has(node.expression.text) && node.arguments.length >= 2 && ts.isArrayLiteralExpression(node.arguments[1])) hookDeps.push(node);
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "then" && isFlagModuleImport(node.expression.expression, ts)) pruneLoader(node);
      ts.forEachChild(node, walk);
    };
    walk(parsed);
    const dropUnused = (name) => {
      const declarations = [];
      const findDeclarations = (node) => {
        const declaredName = node.name && ts.isIdentifier(node.name) ? node.name.text : null;
        if (declaredName === name && (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node) || ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isClassDeclaration(node))) declarations.push(node);
        ts.forEachChild(node, findDeclarations);
      };
      findDeclarations(parsed);
      if (declarations.length !== 1 || !ts.isVariableDeclaration(declarations[0])) return;
      const declaration = declarations[0], statement = declaration.parent?.parent;
      if (!ts.isVariableStatement(statement) || statement.declarationList.declarations.length !== 1 || !(statement.declarationList.flags & ts.NodeFlags.Const) ||
          statement.modifiers?.length || !declaration.initializer) return;
      const initializer = strip(declaration.initializer, ts);
      if (!droppable(initializer, ts, emptiedMaps.size ? isFlagSnapshotRead : undefined) && !ts.isCallExpression(initializer)) return;
      const targets = [statement];
      const findAssignments = (node) => {
        if (ts.isExpressionStatement(node)) {
          const expression = strip(node.expression, ts);
          const left = ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.EqualsToken ? strip(expression.left, ts) : null;
          const target = left ? ts.isIdentifier(left) ? left : ts.isPropertyAccessExpression(left) && ts.isIdentifier(left.expression) ? left.expression : null : null;
          if (target && target.text === name) targets.push(node);
        }
        ts.forEachChild(node, findAssignments);
      };
      findAssignments(parsed);
      const spans = targets.map((target) => statementSpan(current, target.getStart(parsed), target.getEnd()));
      if (spans.some((span) => !span)) return;
      for (const span of spans) cleanup.push([span[0], span[1], ""]);
    };
    for (const name of before) if (!read.has(name) && !names.includes(name)) dropUnused(name);
    if (hookDeps.length === hooksBefore.length) {
      hookDeps.forEach((call, index) => {
        const elements = [...call.arguments[1].elements], body = referencesIn(call.arguments[0], ts);
        const drop = new Set(elements.flatMap((element, position) => {
          const name = hooksBefore[index].deps[position];
          return name && ts.isIdentifier(element) && element.text === name && hooksBefore[index].body.has(name) && !body.has(name) ? [position] : [];
        }));
        if (drop.size) cleanup.push(...(dropElements(elements, drop, parsed) ?? [[elements[0].getStart(parsed), elements.at(-1).getEnd(), ""]]));
      });
    }
    if (failed) return null;
    if (!cleanup.length) return finish(current);
    current = applyEdits(current, dedupeNestedCleanupEdits(cleanup));
    if (current == null) return null;
  }
  return finish(current);
}
