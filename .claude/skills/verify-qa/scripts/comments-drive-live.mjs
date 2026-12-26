import path from "node:path";
import { driveMain } from "./drive-cli.mjs";

function commentId(body, marker) {
  const comments = Array.isArray(body?.comments) ? body.comments : [];
  return comments.find((comment) => JSON.stringify(comment).includes(marker))?.id ?? null;
}

await driveMain("comments", process.argv.slice(2), { post: "comment appears" }, async ({ base, dir, context, page, board, task, projectId, breakStep, step }) => {
  let doubled = 0;
  const opened = 36;
  for (let n = 0; n < opened; n++) {
    const fresh = await context.browser().newContext({ baseURL: base, storageState: await context.storageState(), viewport: { width: 1440, height: 900 } });
    const probe = await fresh.newPage();
    const errors = [];
    probe.on("console", (message) => { if (message.type() === "error") errors.push(message.text().slice(0, 500)); });
    probe.on("pageerror", (error) => errors.push(`pageerror ${error.message.slice(0, 500)}`));
    await probe.addInitScript(() => {
      window.__titles = [];
      let last = "";
      const read = () => {
        const seen = [...document.querySelectorAll("#title-input")].map((title) => {
          const hidden = title.closest("[hidden]");
          return `${hidden ? `hidden:${hidden.id}` : "shown"}${title.closest("[data-instant-ticket-shell]") ? ":stand-in" : ""}`;
        }).join("|") + (document.body?.innerText?.includes("Loading...") ? " +loading" : "");
        if (seen === last) return;
        last = seen;
        window.__titles.push(`${Math.round(performance.now())}ms[${seen}]`);
      };
      new MutationObserver(read).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "style"] });
    });
    await probe.goto(`/detail/project-${projectId}/${task.uniqueIndex}?realtime=on`, { waitUntil: "domcontentloaded" });
    await probe.waitForTimeout(1500);
    const titles = await probe.evaluate(() => window.__titles);
    const two = titles.some((entry) => entry.includes("|"));
    if (two) doubled++;
    console.log(`PROBE ${n} ${two ? "TWO" : "one"} ${titles.join(" ")} errors=${JSON.stringify(errors)}`);
    await fresh.close();
  }
  console.log(`PROBE total ${doubled} of ${opened}`);
  if (breakStep) await page.route("**/api/comments/create", (route) => route.abort());
  const marker = `qacomment${Date.now()}`;
  await page.goto(`/detail/project-${projectId}/${task.uniqueIndex}?realtime=on`, { waitUntil: "domcontentloaded" });
  await page.locator("#title-input").waitFor({ state: "visible", timeout: 30_000 });
  await page.locator("#comment-input").click();
  const editor = page.locator("#comment-input .ProseMirror[contenteditable='true']");
  await editor.waitFor({ state: "visible", timeout: 5_000 });
  await editor.click();
  await page.keyboard.type(`QA drive comment ${marker}`);
  const saved = page.waitForResponse(
    (response) => response.url().includes("/api/comments/create") && response.request().method() === "POST",
    { timeout: 15_000 },
  ).catch(() => null);
  await page.keyboard.press("Control+Enter");
  const response = await saved;
  const outside = () => page.getByTestId("ticket-comment").filter({ hasText: marker }).waitFor({ state: "visible", timeout: 30_000 }).then(() => 1, () => 0);
  const posted = Boolean(response?.ok()) && (await outside()) > 0;
  await page.screenshot({ path: path.join(dir, "01-comment.png") });
  step("comment appears", posted, { status: response?.status() ?? 0 });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator("#title-input").waitFor({ state: "visible", timeout: 30_000 }).catch(() => {});
  const persisted = (await outside()) > 0;
  await page.screenshot({ path: path.join(dir, "02-comment-reload.png") });
  step("comment survives reload", persisted, {});
  let deleted = false;
  const listed = await (await context.request.get(`/api/comments/getByTask?taskId=${task.id}`)).json();
  const found = commentId(listed, marker);
  if (found) {
    const removal = await context.request.post("/api/comments/deleteCommentById", { data: { id: found } });
    const after = await (await context.request.get(`/api/comments/getByTask?taskId=${task.id}`)).json();
    deleted = removal.ok() && commentId(after, marker) === null;
  }
  step("comment deleted by the script", deleted, { found });
});
