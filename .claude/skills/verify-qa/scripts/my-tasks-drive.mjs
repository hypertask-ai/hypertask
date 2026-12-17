import path from "node:path";
import { driveMain } from "./drive-cli.mjs";

await driveMain("my-tasks", process.argv.slice(2), { title: "My Tasks title and list render" }, async ({ dir, page, breakStep, step }) => {
  if (breakStep) await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = '[data-testid="my-tasks-title"] { display: none !important }';
      document.head.append(style);
    });
  });
  await page.goto("/my-tasks?realtime=on", { waitUntil: "domcontentloaded" });
  const titleVisible = await page.locator('[data-testid="my-tasks-title"]').first().waitFor({ state: "visible", timeout: 30_000 }).then(() => true, () => false);
  const listLocator = page.locator('[data-testid="my-tasks-list"]');
  const listVisible = await listLocator.first().waitFor({ state: "visible", timeout: 30_000 }).then(() => true, () => false);
  const list = await listLocator.count();
  const splits = await page.locator('[data-testid="my-tasks-splits-desktop"], [data-testid="my-tasks-splits-phone"]').count();
  await page.screenshot({ path: path.join(dir, "01-my-tasks-1440x900.png") });
  step("My Tasks title and list render", titleVisible && listVisible && list === 1 && splits === 0, { titleVisible, listVisible, list, splits, url: page.url() });
});
