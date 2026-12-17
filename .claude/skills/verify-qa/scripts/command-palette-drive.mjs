import path from "node:path";
import { driveMain } from "./drive-cli.mjs";

const breakShortcut = () => window.addEventListener("keydown", (event) => {
  if (event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
    event.preventDefault();
    event.stopPropagation();
  }
}, true);

await driveMain("command-palette", process.argv.slice(2), { shortcut: "Ctrl+K opens Search" }, async ({ dir, page, breakStep, step }) => {
  if (breakStep) await page.addInitScript(breakShortcut);
  await page.goto("/my-tasks?realtime=on", { waitUntil: "domcontentloaded" });
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("Control+k");
  const opened = await page.locator("#htc-search").first().waitFor({ state: "visible", timeout: 20_000 }).then(() => true, () => false);
  const body = await page.locator("body").innerText().catch(() => "");
  await page.screenshot({ path: path.join(dir, "01-command-palette-1440x900.png") });
  step("Ctrl+K opens Search", opened && /Search/.test(body) && /New Task/.test(body), { opened, url: page.url() });
  await page.keyboard.press("Escape");
});
