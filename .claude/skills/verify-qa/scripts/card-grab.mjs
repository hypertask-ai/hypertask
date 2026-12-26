export async function grabCard(card) {
  await card.scrollIntoViewIfNeeded();
  const box = await card.boundingBox();
  if (!box) return { reachable: false, reason: "card has no box", box };
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const reachable = await card.evaluate(
    (element, { x, y }) => element.contains(document.elementFromPoint(x, y)),
    point,
  );
  return { reachable, reason: reachable ? "" : "card center is covered or off screen", box, point };
}
