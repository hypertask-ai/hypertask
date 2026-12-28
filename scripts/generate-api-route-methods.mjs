import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { servedMethods } from "./route-methods.mjs";

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const APP_ROUTE = /\/route\.ts$/;
const PAGES_ROUTE = /(?:\/index)?\.[jt]sx?$/;
const SKIPPED_ROUTE = /\[\.\.\.|^\/api\/mcp(?:\/|$)/;

function routesUnder(directory, routeFile, methodsOf) {
  return fs.readdirSync(directory, { recursive: true })
    .map((file) => `/${file.split(path.sep).join("/")}`)
    .filter((file) => routeFile.test(file))
    .map((file) => [`/api${file.replace(routeFile, "")}`.replace(/\[([^\].]+)\]/g, "{$1}"), { methods: methodsOf(path.join(directory, file)) }]);
}

export function buildApiRouteMethods(root = defaultRoot) {
  return Object.fromEntries([
    ...routesUnder(path.join(root, "src/pages/api"), PAGES_ROUTE, () => []),
    ...routesUnder(path.join(root, "src/app/api"), APP_ROUTE, (file) => servedMethods(fs.readFileSync(file, "utf8"))),
  ].filter(([route]) => !SKIPPED_ROUTE.test(route)).sort(([left], [right]) => (left < right ? -1 : 1)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const rows = Object.entries(buildApiRouteMethods()).map(([route, entry]) => `  ${JSON.stringify(route)}: ${JSON.stringify(entry)}`);
  fs.writeFileSync(path.join(defaultRoot, "src/generated/api-route-methods.json"), `{\n${rows.join(",\n")}\n}\n`);
}
