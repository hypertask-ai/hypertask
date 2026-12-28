import type { NextApiRequest, NextApiResponse } from "next";
import { timingSafeEqual } from "crypto";

function hasOwnerCliCredential(authorization: string): boolean {
  const secret = process.env.ANNOUNCEMENTS_SECRET_KEY;
  if (!secret) return false;

  const provided = Buffer.from(authorization);
  const expected = Buffer.from(`Bearer ${secret}`);
  return (
    provided.length === expected.length && timingSafeEqual(provided, expected)
  );
}

export async function requireAnnouncementAdmin(
  req: NextApiRequest,
  res: NextApiResponse,
): Promise<boolean> {
  const denial = await announcementAdminDenial(req.headers.authorization);
  if (denial) res.status(denial.status).json({ error: denial.error });
  return !denial;
}

export async function announcementAdminDenial(authorization: string | null | undefined) {
  const unauthorized = { status: 401, error: "Unauthorized" };
  if (typeof authorization !== "string") return unauthorized;

  if (hasOwnerCliCredential(authorization)) return null;

  const match = authorization.match(/^Bearer\s+(\S+)$/);
  if (!match) return unauthorized;

  try {
    const { getAuth } = await import("@/lib/firebase-admin");
    const claims = await getAuth().verifyIdToken(match[1], true);
    return claims.admin === true ? null : { status: 403, error: "Forbidden" };
  } catch {
    return unauthorized;
  }
}
