export const CODE_MODE_RESOURCE_ALIASES = Object.freeze({
  tasks: 'hypertask_tasks',
  projects: 'hypertask_projects',
  sections: 'hypertask_sections',
  comments: 'hypertask_comments',
  inbox: 'hypertask_inbox',
  search: 'hypertask_search',
  views: 'hypertask_views',
  pages: 'hypertask_pages',
  reports: 'hypertask_reports',
  labels: 'hypertask_labels',
  agents: 'hypertask_agents',
  time: 'hypertask_time',
  decisions: 'hypertask_decisions',
  webhooks: 'hypertask_webhooks',
  customFields: 'hypertask_custom_fields',
  drafts: 'hypertask_drafts',
  skills: 'hypertask_skills',
  user: 'hypertask_user_context',
})

export type CodeModeResource = keyof typeof CODE_MODE_RESOURCE_ALIASES
export type CodeModeCall = (name: string, args?: Record<string, unknown>) => Promise<unknown>
export type FluentAction = (input?: Record<string, unknown> | null, options?: Record<string, unknown> | null) => Promise<unknown>
export type FluentHypertask = Readonly<{ call: CodeModeCall } & Record<CodeModeResource, Readonly<Record<string, FluentAction>>>>
export type FluentProxyOptions = { readOnlyActions?: Record<string, readonly string[]> }

const PROMISE_AND_JSON_HOOKS = ['then', 'toJSON']
const RESOURCE_NAMES = Object.keys(CODE_MODE_RESOURCE_ALIASES).join(', ')

function lookupTable<T>(entries: Iterable<readonly [string, T]>): Record<string, T> {
  return Object.assign(Object.create(null), Object.fromEntries(entries))
}

function readOnlyOperations({ readOnlyActions }: FluentProxyOptions): Record<string, true> | null {
  if (readOnlyActions === undefined) return null
  return lookupTable(Object.entries(readOnlyActions).flatMap(([tool, actions]) =>
    actions.map((action): [string, true] => [`${tool}.${action}`, true])))
}

export function buildFluentProxyPrelude(options: FluentProxyOptions = {}): string {
  const operations = readOnlyOperations(options)
  return `var hypertask = ((base) => {
  "use strict";
  const { parse, stringify } = JSON;
  const table = (entries) => Object.assign(Object.create(null), entries);
  const aliases = table(${JSON.stringify(CODE_MODE_RESOURCE_ALIASES)});
  const readable = ${operations ? `table(${JSON.stringify(operations)})` : 'null'};
  const hooks = table({ then: true, toJSON: true });
  const call = readable === null ? base.call : Object.freeze(async (name, args) => {
    const request = parse(stringify(args ?? {}));
    const operation = name + "." + request.action;
    if (!(operation in readable)) throw new Error("Code Mode is read-only: " + operation + " is not allowed");
    return base.call(name, request);
  });
  const resource = (alias) => new Proxy(Object.freeze(table({})), {
    get: (_, action) => {
      if (typeof action !== "string" || action in hooks) throw new TypeError("hypertask." + alias + " has no action " + String(action));
      return (input, options) => call(aliases[alias], { action, input: input ?? {}, ...(options ?? {}) });
    },
  });
  return new Proxy(Object.freeze(table({ call })), {
    get: (target, name) => {
      if (name === "call") return target.call;
      if (typeof name !== "string" || !(name in aliases)) {
        throw new TypeError("Unknown Code Mode resource " + String(name) + ". Use hypertask.call, or one of: ${RESOURCE_NAMES}");
      }
      return resource(name);
    },
  });
})(globalThis.hypertask);`
}

export function createFluentHypertaskRuntime(callFn: CodeModeCall, options: FluentProxyOptions = {}): FluentHypertask {
  const aliases = lookupTable(Object.entries(CODE_MODE_RESOURCE_ALIASES))
  const readable = readOnlyOperations(options)
  const call: CodeModeCall = readable === null ? callFn : async (name, args) => {
    const request: Record<string, unknown> = JSON.parse(JSON.stringify(args ?? {}))
    const operation = `${name}.${request.action}`
    if (!(operation in readable)) throw new Error(`Code Mode is read-only: ${operation} is not allowed`)
    return callFn(name, request)
  }
  const resource = (alias: string) => new Proxy<Record<string, FluentAction>>(Object.freeze(lookupTable<FluentAction>([])), {
    get: (_, action): FluentAction => {
      if (typeof action !== 'string' || PROMISE_AND_JSON_HOOKS.includes(action)) throw new TypeError(`hypertask.${alias} has no action ${String(action)}`)
      return (input, callOptions) => call(aliases[alias], { action, input: input ?? {}, ...(callOptions ?? {}) })
    },
  })
  const target: FluentHypertask = Object.freeze(Object.assign(Object.create(null), { call }))
  return new Proxy(target, {
    get: (_, name) => {
      if (name === 'call') return call
      if (typeof name !== 'string' || !(name in aliases)) {
        throw new TypeError(`Unknown Code Mode resource ${String(name)}. Use hypertask.call, or one of: ${RESOURCE_NAMES}`)
      }
      return resource(name)
    },
  })
}
