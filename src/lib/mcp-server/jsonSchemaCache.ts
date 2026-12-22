const entriesByOwner = new WeakMap<object, Map<string, unknown>>()

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value
  Object.freeze(value)
  for (const child of Object.values(value)) deepFreeze(child)
  return value
}

export function memoizeFor<T>(owner: object, key: string, build: () => T): T {
  let entries = entriesByOwner.get(owner)
  if (!entries) entriesByOwner.set(owner, (entries = new Map()))
  if (!entries.has(key)) entries.set(key, build())
  return entries.get(key) as T
}

export function frozenJsonSchema<T extends object>(owner: object, key: string, build: () => T): T {
  return memoizeFor(owner, `json:${key}`, () => deepFreeze(structuredClone(build())))
}
