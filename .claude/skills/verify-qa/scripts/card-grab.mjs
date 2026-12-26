const dragLayerMounted = (element) => {
  const contextId = element.getAttribute("data-rfd-drag-handle-context-id");
  return [...document.querySelectorAll("style[data-rfd-always]")].some(
    (style) => style.getAttribute("data-rfd-always") === contextId,
  );
};

export async function waitForDragLayer(card, { attempts = 100, delayMs = 100 } = {}) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (await card.evaluate(dragLayerMounted)) return true;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  return false;
}

export async function grabCard(card, wait) {
  if (!(await waitForDragLayer(card, wait))) return { reachable: false, reason: "drag layer never mounted" };
  const boxBeforeScroll = await card.boundingBox();
  await card.scrollIntoViewIfNeeded();
  const box = await card.boundingBox();
  if (!box) return { reachable: false, reason: "card has no box", boxBeforeScroll };
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const reachable = await card.evaluate(
    (element, { x, y }) => element.contains(document.elementFromPoint(x, y)),
    point,
  );
  return { reachable, reason: reachable ? "" : "card center is covered or off screen", boxBeforeScroll, point };
}
