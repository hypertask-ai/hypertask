import type { TestContext } from "node:test";

type Stubs = Record<string, unknown>;

type LoadOptions = {
  cache?: Map<string, unknown>;
  globals?: Record<string, unknown>;
};

type Element = {
  type: unknown;
  props?: Record<string, unknown> & { children?: unknown };
};

export function loadModule(
  file: "src/lib/analytics/fathom.ts",
  stubs?: Stubs,
): typeof import("../../src/lib/analytics/fathom");
export function loadModule<T = unknown>(file: string, stubs?: Stubs, options?: LoadOptions): T;
export function loadSource<T = unknown>(source: string, stubs?: Stubs, options?: LoadOptions & { tsx?: boolean }): T;
type PagesHandler = (req: { body?: unknown; [key: string]: unknown }, res: object) => Promise<unknown>;
export function asPagesHandler(route: { POST: (request: Request) => Promise<Response> }): PagesHandler;
export function stubModule(
  context: Pick<TestContext, "after">,
  specifier: string,
  exports: unknown,
): void;
export function reloadModule(specifier: string): void;
export function findElement(element: unknown, type: unknown): Element | undefined;
export const root: string;
