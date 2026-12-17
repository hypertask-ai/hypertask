import path from "node:path";
import { driveMain } from "./drive-cli.mjs";

await driveMain("agents-directory", process.argv.slice(2), { heading: "Agents heading renders" }, async ({ dir, page, breakStep, step }) => {
  if (breakStep) await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = "h1 { display: none !important }";
      document.head.append(style);
    });
  });
  await page.goto("/agents?realtime=on", { waitUntil: "domcontentloaded" });
  const headingVisible = await page.getByRole("heading", { name: "Agents", exact: true }).first().waitFor({ state: "visible", timeout: 30_000 }).then(() => true, () => false);
  const settled = await page.getByText(/\d+ agents? · \d+ running|No agents yet\./).first().waitFor({ state: "visible", timeout: 30_000 }).then(() => true, () => false);
  await page.screenshot({ path: path.join(dir, "01-agents-directory-1440x900.png") });
  step("Agents heading renders", headingVisible, { url: page.url() });
  step("the agents list settles", settled, { url: page.url() });
});
