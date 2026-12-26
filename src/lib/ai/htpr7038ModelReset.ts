import type { User } from "@prisma/client";
import { cache } from "react";
import prisma from "@/lib/prisma";
import { getRedis } from "@/lib/redis";
import { ensureHtpr9019ModelChoiceAuto } from "@/lib/ai/htpr9019ModelChoiceAuto";
import { parseUserId, type UserId } from "@/lib/ids";

export type Htpr7038ModelResetResult = "done" | "reset" | "failed";

const resetSavedHaikuChoicesOnce = cache(async (userId: UserId): Promise<Htpr7038ModelResetResult> => {
  try {
    const done = await prisma.htpr7038ModelChoiceResetDone.findUnique({
      where: { userId },
      select: { userId: true },
    });
    if (done) return "done";

    const changed = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(7038, ${userId})`;
      const marker = await tx.htpr7038ModelChoiceResetDone.createMany({
        data: { userId },
        skipDuplicates: true,
      });
      if (!marker.count) return false;
      await tx.$queryRaw`SELECT "userId" FROM "UserSetting" WHERE "userId" = ${userId} FOR UPDATE`;
      const updated = await tx.$executeRaw`
        WITH RECURSIVE setting AS (
          SELECT "userId", "aiModelPreferences" AS preferences
          FROM "UserSetting" WHERE "userId" = ${userId}
        ), surfaces(surface) AS (
          VALUES ('aiChat'), ('taskWriter'), ('writeWithAi'), ('improveWriting'), ('askAi')
        ), choices AS (
          SELECT ARRAY[surface] AS path, preferences -> surface AS value
          FROM setting CROSS JOIN surfaces
          UNION ALL
          SELECT ARRAY['teams', team.key, surface], team.value -> surface
          FROM setting
          CROSS JOIN LATERAL jsonb_each(
            CASE WHEN jsonb_typeof(preferences -> 'teams') = 'object'
                 THEN preferences -> 'teams' ELSE '{}'::jsonb END
          ) team
          CROSS JOIN surfaces
          WHERE jsonb_typeof(team.value) = 'object'
        ), changes AS (
          SELECT path, value, row_number() OVER (ORDER BY path) AS n
          FROM choices
          WHERE jsonb_typeof(value) = 'string'
            AND value <> '"claude-haiku-5-5"'::jsonb
        ), backup AS (
          INSERT INTO htpr_7038_model_choice_backup (user_id, location, previous_value)
          SELECT ${userId}, to_jsonb(path)::text, value #>> '{}' FROM changes
          ON CONFLICT (user_id, location) DO NOTHING
        ), reset(n, preferences) AS (
          SELECT 0::bigint, preferences FROM setting
          UNION ALL
          SELECT changes.n, jsonb_set(reset.preferences, changes.path, '"claude-haiku-5-5"'::jsonb, false)
          FROM reset JOIN changes ON changes.n = reset.n + 1
        )
        UPDATE "UserSetting" SET "aiModelPreferences" = reset.preferences
        FROM reset
        WHERE "userId" = ${userId} AND reset.n = (SELECT count(*) FROM changes) AND reset.n > 0
      `;
      if (updated > 0) {
        const redis = await getRedis();
        await redis.setex(`user:${userId}:user-preferences`, 10, "__invalidated__");
      }
      return updated > 0;
    });
    return changed ? "reset" : "done";
  } catch {
    console.warn("[HTPR-7038] Saved-choice reset failed; continuing with existing preferences");
    return "failed";
  }
});

export const ensureHtpr7038ModelReset = cache(async (viewerId: User["id"]): Promise<Htpr7038ModelResetResult> => {
  const parsedUserId = parseUserId(viewerId);
  if (!parsedUserId.ok) return "failed";
  const userId = parsedUserId.value;
  let hadMissingMarker = false;
  if (prisma.htpr9019ModelChoiceAutoDone?.findUnique && prisma.htpr7038ModelChoiceResetDone?.findUnique) {
    try {
      const [autoDone, resetDone] = await Promise.all([
        prisma.htpr9019ModelChoiceAutoDone.findUnique({ where: { userId }, select: { userId: true } }),
        prisma.htpr7038ModelChoiceResetDone.findUnique({ where: { userId }, select: { userId: true } }),
      ]);
      if (autoDone && resetDone) return "done";
      hadMissingMarker = true;
    } catch (error) {
      console.warn("[HTPR-7038] Marker lookup failed; continuing with the reset", error instanceof Error ? error.name : "unknown");
    }
  }
  const switched = await ensureHtpr9019ModelChoiceAuto(userId);
  if (switched === "failed") return "failed";
  const reset = await resetSavedHaikuChoicesOnce(userId);
  if (switched === "switched" || reset === "reset") return "reset";
  if (hadMissingMarker && reset === "done" && prisma.htpr9019ModelChoiceAutoDone?.findUnique && prisma.htpr7038ModelChoiceResetDone?.findUnique) {
    try {
      const [autoDoneAfter, resetDoneAfter] = await Promise.all([
        prisma.htpr9019ModelChoiceAutoDone.findUnique({ where: { userId }, select: { userId: true } }),
        prisma.htpr7038ModelChoiceResetDone.findUnique({ where: { userId }, select: { userId: true } }),
      ]);
      if (autoDoneAfter && resetDoneAfter) return "reset";
    } catch (error) {
      console.warn("[HTPR-7038] Marker recheck failed; keeping the reset result", error instanceof Error ? error.name : "unknown");
    }
  }
  return reset;
});
