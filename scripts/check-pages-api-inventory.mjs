#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const INVENTORY_PATH = "scripts/lib/pages-api-inventory.json";
export const API_ROOT = "src/pages/api";
export const CATEGORIES = Object.freeze([
  "external-webhook-or-queue",
  "active-internal",
  "unreferenced-candidate",
]);

const ROUTE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx"]);

const EXTERNAL_MARKERS = [
  { label: "QStash signature verification", pattern: /qstash|verifySignature/i },
  {
    label: "Stripe webhook signature verification",
    pattern: /constructEvent|stripe\.webhooks|stripe-signature|STRIPE_WEBHOOK_SECRET/i,
  },
  {
    label: "external webhook signature verification",
    pattern: /x-hub-signature|x-slack-signature|svix|verifyWebhookSignature/i,
  },
];

export function listRouteFiles(root) {
  const base = join(root, API_ROOT);
  if (!existsSync(base)) return [];
  const files = [];
  const walk = (dir, prefix) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        walk(full, `${prefix}${name}/`);
        continue;
      }
      if (ROUTE_EXTENSIONS.has(name.slice(name.lastIndexOf(".")))) {
        files.push(`${API_ROOT}/${prefix}${name}`);
      }
    }
  };
  walk(base, "");
  return files.sort();
}

export function routeUrl(routeFile) {
  const url = `/${routeFile.replace(/^src\/pages\//, "").replace(/\.(tsx?|jsx?)$/, "")}`;
  return url.replace(/\/index$/, "");
}

function sourceTexts(root) {
  const base = join(root, "src");
  if (!existsSync(base)) return [];
  const files = [];
  const walk = (dir, prefix) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        walk(full, `${prefix}${name}/`);
        continue;
      }
      if (!ROUTE_EXTENSIONS.has(name.slice(name.lastIndexOf(".")))) continue;
      files.push([`src/${prefix}${name}`, readFileSync(full, "utf8")]);
    }
  };
  walk(base, "");
  return files;
}

export function internalCallers(routeFile, sources) {
  const pattern = new RegExp(`${routeUrl(routeFile).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w/-])`);
  return sources
    .filter(([sourceFile, text]) => sourceFile !== routeFile && pattern.test(text))
    .map(([sourceFile]) => sourceFile);
}

export function validateProtectedRemovals(baseInventory, headInventory) {
  const baseRoutes = baseInventory?.routes ?? {};
  const headRoutes = headInventory?.routes ?? {};
  const cutovers = headInventory?.cutovers ?? {};
  const violations = [];
  for (const [routeFile, category] of Object.entries(baseRoutes)) {
    if (category !== "external-webhook-or-queue") continue;
    if (Object.hasOwn(headRoutes, routeFile)) continue;
    const record = cutovers[routeFile];
    if (typeof record === "string" && record.trim()) continue;
    violations.push(
      `PROTECTED REMOVAL: ${routeFile} left ${INVENTORY_PATH} as an "external-webhook-or-queue" route without a cutover record. Record the external provider cutover under "cutovers" in ${INVENTORY_PATH} before deleting it.`,
    );
  }
  return violations;
}

function protectedExternalPaths(root) {
  const configFile = join(root, "vercel.json");
  const protectedPaths = new Map();
  if (!existsSync(configFile)) return protectedPaths;
  const config = JSON.parse(readFileSync(configFile, "utf8"));
  for (const cron of config.crons ?? []) {
    if (cron?.path) protectedPaths.set(cron.path, "listed in vercel.json crons");
  }
  const rules = [...(config.rewrites ?? []), ...(config.redirects ?? [])];
  for (const rule of rules) {
    if (rule?.source) protectedPaths.set(rule.source, "listed in vercel.json rewrites");
    if (rule?.destination) protectedPaths.set(rule.destination, "listed in vercel.json rewrites");
  }
  return protectedPaths;
}

export function externalEvidence(root, routeFile, protectedPaths) {
  const reasons = [];
  const listed = protectedPaths.get(routeUrl(routeFile));
  if (listed) reasons.push(listed);
  const source = readFileSync(join(root, routeFile), "utf8");
  for (const marker of EXTERNAL_MARKERS) {
    if (marker.pattern.test(source)) reasons.push(marker.label);
  }
  return reasons;
}

export function validateInventory(root, baseInventory = null) {
  const inventoryFile = join(root, INVENTORY_PATH);
  let inventory;
  try {
    inventory = JSON.parse(readFileSync(inventoryFile, "utf8"));
  } catch (error) {
    return [
      `INVENTORY: cannot read ${INVENTORY_PATH} (${error.message}). Restore it with every tracked route classified.`,
    ];
  }
  const routes = inventory?.routes;
  if (!routes || typeof routes !== "object" || Array.isArray(routes)) {
    return [
      `INVENTORY SHAPE: ${INVENTORY_PATH} must contain a "routes" object mapping each route file to its category.`,
    ];
  }

  const violations = [];
  const protectedPaths = protectedExternalPaths(root);
  const onDisk = new Set(listRouteFiles(root));
  let sources = null;

  for (const routeFile of onDisk) {
    if (!Object.hasOwn(routes, routeFile)) {
      violations.push(
        `MISSING: ${routeFile} is not classified in ${INVENTORY_PATH}. Add it as "active-internal", "external-webhook-or-queue", or "unreferenced-candidate".`,
      );
    }
  }

  for (const [routeFile, category] of Object.entries(routes)) {
    if (!onDisk.has(routeFile)) {
      violations.push(
        `STALE: ${routeFile} is listed in ${INVENTORY_PATH} but no longer exists. Delete its row in the change that retires the route.`,
      );
      continue;
    }
    if (!CATEGORIES.includes(category)) {
      violations.push(
        `INVALID CATEGORY: ${routeFile} has "${category}". Use one of: ${CATEGORIES.join(", ")}.`,
      );
      continue;
    }
    if (category !== "unreferenced-candidate") continue;
    const reasons = externalEvidence(root, routeFile, protectedPaths);
    if (reasons.length) {
      violations.push(
        `MISCLASSIFIED: ${routeFile} is "unreferenced-candidate" but keeps an external caller (${reasons.join("; ")}). Deleting it breaks a live external provider. Classify it "external-webhook-or-queue".`,
      );
      continue;
    }
    sources ??= sourceTexts(root);
    const callers = internalCallers(routeFile, sources);
    if (callers.length) {
      violations.push(
        `REFERENCED: ${routeFile} is "unreferenced-candidate" but src/ calls it from ${callers.join(", ")}. Classify it "active-internal" or delete the caller.`,
      );
    }
  }

  if (baseInventory) violations.push(...validateProtectedRemovals(baseInventory, inventory));

  return violations;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const violations = validateInventory(fileURLToPath(new URL("../", import.meta.url)));
  if (violations.length) {
    console.error(violations.join("\n"));
    process.exitCode = 1;
  }
}
