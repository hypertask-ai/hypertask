export type DeliveryAccess = "allowed" | "denied" | "unavailable";

export const ACCESS_CHECK_UNAVAILABLE = {
  ok: false,
  statusCode: null,
  durationMs: 0,
  error: "Access check was unavailable",
};

export async function resolveDeliveryAccess(
  deliveryId: string,
  isAuthorized: () => Promise<boolean>,
): Promise<DeliveryAccess> {
  try {
    return (await isAuthorized()) ? "allowed" : "denied";
  } catch (error) {
    console.warn("[webhook delivery] access check failed; delivery will retry", { deliveryId, error });
    return "unavailable";
  }
}
