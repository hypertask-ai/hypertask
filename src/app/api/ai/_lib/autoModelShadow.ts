import type { UserId } from "@/lib/ids";

export async function autoModelShadowEnabled(userId: UserId | null | undefined): Promise<boolean> {
  return typeof userId === "number" && Number.isInteger(userId) && userId > 0;
}
