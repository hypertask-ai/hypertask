import { ServerError } from "@/lib/api/refusalError";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_11160_REAL_USER_LOOKUP_ERRORS_FLAG } from "@/lib/flags/keys";
import type { UserId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import type { IUser } from "@/models/model";

export async function loadSessionUserRecord(userId: UserId): Promise<IUser> {
  let failure: unknown = new ServerError("Signed-in user record not found");
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        uid: true,
        displayName: true,
        photoURL: true,
        email: true,
        accountId: true,
      },
    });
    if (user) return user as IUser;
  } catch (error) {
    failure = error;
  }
  if (await isFeatureEnabled(HTPR_11160_REAL_USER_LOOKUP_ERRORS_FLAG, userId)) throw failure;
  return { id: userId as number } as IUser;
}
