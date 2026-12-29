export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"];
const DESTRUCTURED_EXPORT = /^export\s+(?:const|let|var)\s+\{([^}]*)\}\s*=/gm;

export function extractRouteMethods(source) {
  const names = new Set();
  for (const [, name] of source.matchAll(/^export\s+(?:async\s+)?(?:function\*?|const|let|var)\s+([A-Z]+)\b/gm)) {
    names.add(name);
  }
  for (const [, list] of source.matchAll(/^export\s*(?:type\s+)?\{([^}]*)\}/gm)) {
    for (const item of list.split(",")) names.add(item.trim().split(/\s+as\s+/).pop());
  }
  return HTTP_METHODS.filter((method) => names.has(method));
}

export function servedMethods(source) {
  const destructured = Array.from(source.matchAll(DESTRUCTURED_EXPORT), ([, names]) => names.split(",").map((name) => name.split(":").pop().trim())).flat();
  const exported = new Set([...extractRouteMethods(source), ...destructured]);
  return HTTP_METHODS.filter((method) => exported.has(method));
}
