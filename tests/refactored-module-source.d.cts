declare const source: typeof import("node:fs") & {
  readFunctionSource(file: string, name: string): string | undefined;
};

export = source;
