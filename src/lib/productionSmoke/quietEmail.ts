import type { UserId } from "@/lib/ids";

export type EmailSettingWriter = {
  userSetting: {
    updateMany: (args: {
      where: { userId: UserId };
      data: { notification: boolean };
    }) => Promise<unknown>;
  };
};

export async function silenceCoreSmokeEmail(
  userId: UserId,
  db: EmailSettingWriter,
): Promise<void> {
  await db.userSetting.updateMany({
    where: { userId },
    data: { notification: false },
  });
}
