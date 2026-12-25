import { createHash } from "node:crypto";
import { getQstashClient, qstashCallbackBase } from "@/lib/qstash";
import { getRedis } from "@/lib/redis";

export const SWEEP_QUEUE_PATH = "/api/queues/sweep";
export const SWEEP_SCHEDULE_CRON = "* * * * *";
export const SWEEP_SCHEDULE_ID =
  process.env.QSTASH_SWEEP_SCHEDULE_ID?.trim() || "hypertask-sweep-v1";
export const STARTUP_REGISTRATION_INTERVAL_SECONDS = 60 * 60;
export const STARTUP_REGISTRATION_RETRY_SECONDS = 60;

export function shouldAutoEnsureSweepSchedule() {
  if (process.env.QSTASH_AUTO_REGISTER_SWEEP === "false") return false;
  if (process.env.QSTASH_AUTO_REGISTER_SWEEP === "true") return true;

  if (process.env.VERCEL_ENV === "preview") return false;

  return process.env.NODE_ENV === "production";
}

type SweepScheduleRequest = ReturnType<typeof sweepScheduleRequest>;

function sweepScheduleRequest() {
  return {
    scheduleId: SWEEP_SCHEDULE_ID,
    destination: `${qstashCallbackBase()}${SWEEP_QUEUE_PATH}`,
    cron: SWEEP_SCHEDULE_CRON,
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ schedule: SWEEP_SCHEDULE_ID }),
  };
}

async function createSweepSchedule(request: SweepScheduleRequest) {
  const schedule = await getQstashClient().schedules.create(request);

  return {
    scheduleId: schedule.scheduleId,
    destination: request.destination,
    cron: request.cron,
  };
}

export async function ensureSweepSchedule() {
  return createSweepSchedule(sweepScheduleRequest());
}

export async function ensureSweepScheduleOnStartup() {
  const request = sweepScheduleRequest();
  const claimKey = `qstash:sweep-schedule:startup:${createHash("sha256")
    .update(JSON.stringify(request))
    .digest("hex")
    .slice(0, 32)}`;
  const redis = await getRedis();
  const claimed = await redis.set(
    claimKey,
    "registering",
    "EX",
    STARTUP_REGISTRATION_INTERVAL_SECONDS,
    "NX",
  );
  if (claimed !== "OK") return null;

  try {
    return await createSweepSchedule(request);
  } catch (error) {
    await redis
      .set(claimKey, "failed", "EX", STARTUP_REGISTRATION_RETRY_SECONDS)
      .catch((markError: unknown) => {
        console.warn("%s", "[qstash] sweep schedule retry marker failed", markError);
      });
    throw error;
  }
}
