#!/usr/bin/env node

import process from "node:process";
import { pathToFileURL } from "node:url";

const EXACT_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function parseExactVersion(version) {
  return EXACT_VERSION.exec(version ?? "")?.slice(1).map(Number) ?? null;
}

export function isPinnedOrNextPatch(pinned, candidate) {
  const pin = parseExactVersion(pinned);
  const next = parseExactVersion(candidate);
  if (!pin || !next) return false;
  const [major, minor, patch] = pin;
  return (
    next[0] === major &&
    next[1] === minor &&
    (next[2] === patch || next[2] === patch + 1)
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [pinned, candidate] = process.argv.slice(2);
  if (!isPinnedOrNextPatch(pinned, candidate)) {
    console.error(
      `CLI version ${candidate || "(missing)"} is neither the pinned ${pinned || "(missing)"} nor its exact next patch`,
    );
    process.exitCode = 1;
  }
}
