export async function autoModelShadowEnabled(userId: number | null | undefined): Promise<boolean> {
  return typeof userId === "number" && Number.isInteger(userId) && userId > 0;
}
