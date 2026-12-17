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
  const hydrated = await page.locator('[data-testid="my-tasks-title"]').first().waitFor({ state: "visible", timeout: 30_000 }).then(() => true, () => false);
  const palette = page.locator("#htc-search").first();
  let opened = false;
  const deadline = Date.now() + 20_000;
  while (!opened && Date.now() < deadline) {
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press("Control+k");
    opened = await palette.waitFor({ state: "visible", timeout: 1_500 }).then(() => true, () => false);
  }
  const body = await page.locator("body").innerText().catch(() => "");
  await page.screenshot({ path: path.join(dir, "01-command-palette-1440x900.png") });
  step("Ctrl+K opens Search", opened && /Search/.test(body) && /New Task/.test(body), { opened, hydrated, url: page.url() });
  await page.keyboard.press("Escape");
});
