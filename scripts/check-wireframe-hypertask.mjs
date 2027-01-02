#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const RULES = [
  {
    id: "no-popover-menu",
    pattern: /\b(?:account-popover|dropdown-menu|floating-menu|rail-popover|sidebar-menu)\b|role=["']menu["']/i,
    message: "Wireframe uses a floating popover or dropdown menu. Route every action and sub-menu through Hypertask's 560px Ctrl+K command palette shell.",
  },
  {
    id: "no-modal-shortcut-footer",
    pattern: /\bmodal-foot(?:er)?\b|\bctrlk-footer\b|Press\s*(?:<[^>]+>)*\s*1[\s\S]{0,60}Esc/i,
    message: "Wireframe adds a keyboard-shortcut footer bar inside a Ctrl+K or sub-menu modal. Real Hypertask Ctrl+K has no footer bar (HTPR-8947).",
  },
  {
    id: "no-stale-ctrlk-colors",
    pattern: /#333b47\b|#4f5766\b/i,
    message: "Wireframe uses stale pre-2026 Ctrl+K colors (#333B47 / #4f5766). Use --bg-modalBackground (#FFFFFF Light, #141414 AMOLED, #1F2125 Graphite 2).",
  },
  {
    id: "no-purple-accent",
    pattern: /#4455bb\b|#c668ff\b|hypertasks-(?:ai-)?purple\b/i,
    message: "Wireframe uses forbidden purple accents. Hypertask UI has zero purple; use neutral theme tokens or hypertasks-header-blue.",
  },
  {
    id: "ctrlk-submenu-width-560",
    check(html) {
      const modalBlocks = [...html.matchAll(/\.(?:modal-card|ctrlk-card|palette-modal|command-modal)\s*\{([^}]*)\}/gi)];
      const bad = [];
      for (const match of modalBlocks) {
        const widthMatch = match[1].match(/\b(?:min-)?width\s*:\s*(\d+)px/i);
        if (widthMatch && Number(widthMatch[1]) < 560) {
          bad.push(`Modal width is ${widthMatch[1]}px, below Hypertask's canonical 560px Ctrl+K shell width (sm:min-w-[560px]).`);
        }
      }
      return bad;
    },
  },
];

export function auditWireframeHtml(html) {
  const source = String(html ?? "");
  const violations = [];
  for (const rule of RULES) {
    if (typeof rule.check === "function") {
      for (const message of rule.check(source)) violations.push({ rule: rule.id, message });
    } else if (rule.pattern.test(source)) {
      violations.push({ rule: rule.id, message: rule.message });
    }
  }
  return violations;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = process.argv.slice(2);
  if (!files.length) {
    console.error("Usage: node scripts/check-wireframe-hypertask.mjs <file.html> [...]");
    process.exit(2);
  }
  let failed = false;
  for (const file of files) {
    const violations = auditWireframeHtml(readFileSync(file, "utf8"));
    if (violations.length) {
      failed = true;
      for (const v of violations) console.error(`${file}: [${v.rule}] ${v.message}`);
    } else {
      console.log(`${file}: wireframe ok`);
    }
  }
  if (failed) process.exit(1);
}
