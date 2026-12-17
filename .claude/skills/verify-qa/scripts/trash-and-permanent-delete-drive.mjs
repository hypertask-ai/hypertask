import path from "node:path";
import { driveMain } from "./drive-cli.mjs";

await driveMain("trash-and-permanent-delete", process.argv.slice(2), { heading: "the board trash heading and row render" }, async ({ dir, context, page, task, projectId, breakStep, step }) => {
  if (breakStep) await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = "h1 { display: none !important }";
      document.head.append(style);
    });
  });
  const trashed = await context.request.post("/api/queues/tasks/taskDeleteReminder", { data: { taskId: task.id } });
  await page.goto(`/trash/${projectId}`, { waitUntil: "domcontentloaded" });
  const headingVisible = await page.locator("h1", { hasText: "Trash" }).first().waitFor({ state: "visible", timeout: 30_000 }).then(() => true, () => false);
  const row = page.locator("#trash-0");
  const rowVisible = await row.waitFor({ state: "visible", timeout: 20_000 }).then(() => true, () => false);
  const rowText = rowVisible ? await row.innerText().catch(() => "") : "";
  await page.screenshot({ path: path.join(dir, "01-trash-1440x900.png") });
  step("the board trash heading and row render", trashed.ok() && headingVisible && rowVisible && rowText.includes("[qa-runner] trash-and-permanent-delete drive"), { status: trashed.status(), headingVisible, rowVisible });
});
