import type { UserId } from "@/lib/ids";

export type EmailSettingWriter = {
  userSetting: {
    updateMany: (args: {
      where: { userId: UserId | number };
      data: { notification: boolean };
    }) => Promise<unknown>;
  };
};

export async function silenceCoreSmokeEmail(
  userId: UserId | number,
  db: EmailSettingWriter,
): Promise<void> {
  await db.userSetting.updateMany({
    where: { userId },
    data: { notification: false },
  });
}
