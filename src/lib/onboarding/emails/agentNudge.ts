import { LogType, Status } from "@prisma/client";
import { fallbackBaseUrl } from "@/lib/auth/requestBaseUrl";
import { sendEmail } from "@/lib/email/sendEmail";
import { unsubscribeHeaders, unsubscribeUrl } from "@/lib/email/unsubscribe";
import { getFirstAgentConnection } from "@/lib/onboarding/agentConnection";
import { MCP_ADD_COMMAND } from "@/lib/onboarding/installCommands";
import prisma from "@/lib/prisma";
import { publishJob } from "@/lib/qstash";
import { getRedis } from "@/lib/redis";
import { trackActivation } from "@/lib/telemetry/activationAnalytics";
import { onboardingEmailSkipReason, onboardingIdentitySkipReason } from "./eligibility";
import { renderOnboardingEmail } from "./layout";
import type { UserId } from "@/lib/ids";

const QUEUE_PATH = "/api/queues/agentNudgeEmailQueue";
const NUDGE_DELAY_MS = 24 * 60 * 60 * 1000;

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

export async function maybeScheduleAgentNudge(userId: UserId | number) {
  try {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) return "missing_user";
    const reason = onboardingIdentitySkipReason(user);
    if (reason) return reason;
    const redis = await getRedis();
    const email = user.email.trim().toLowerCase();
    const scheduledKey = `onboarding:nudge-scheduled:${userId}`;
    const [armedResult, scheduledResult] = await Promise.allSettled([
      redis.get(`onboarding:qa-armed:${email}`),
      redis.get(scheduledKey),
    ]);
    const armed = Boolean(settledValue(armedResult));
    if (settledValue(scheduledResult)) return "already_scheduled";
    const claimKey = `onboarding:nudge-scheduling:${userId}`;
    if (!await redis.set(claimKey, new Date().toISOString(), "EX", 600, "NX")) return "already_scheduling";
    try {
      await publishJob({
        path: QUEUE_PATH,
        body: { userId },
        notBefore: Math.ceil((armed ? Date.now() + 120 * 1000 : user.joinedAt.getTime() + NUDGE_DELAY_MS) / 1000),
      });
      await redis.set(scheduledKey, new Date().toISOString());
      return "scheduled";
    } catch (error) {
      await redis.del(claimKey);
      throw error;
    }
  } catch (error) {
    console.error("[onboarding/agent-nudge] scheduling failed", error);
    return "failed";
  }
}

export async function sendAgentNudgeEmail(userId: UserId | number) {
  const skip = async (reason: string) => {
    await prisma.logs.create({ data: { log: `agent_nudge_email_skipped:${reason}`, type: LogType.Signup, status: Status.Normal, LoggedById: userId } });
    return reason;
  };
  const user = await prisma.user.findUnique({ where: { id: userId }, include: { UserSetting: true } });
  if (!user) return "missing_user";
  const reason = onboardingEmailSkipReason(user);
  if (reason) return skip(reason);
  const redis = await getRedis();
  const email = user.email.trim().toLowerCase();
  const sentKey = `onboarding:nudge-sent:${userId}`;
  const [armedResult, agentConnectionResult, sentRedisResult, sentLogResult] = await Promise.allSettled([
    redis.get(`onboarding:qa-armed:${email}`),
    getFirstAgentConnection(userId),
    redis.get(sentKey),
    prisma.logs.findFirst({ where: { LoggedById: userId, log: "agent_nudge_email_sent" } }),
  ]);
  const armed = Boolean(settledValue(armedResult));
  if (settledValue(agentConnectionResult)) return skip("agent_connected");
  if (settledValue(sentRedisResult) || settledValue(sentLogResult)) return skip("already_sent");
  if (!armed && Date.now() < user.joinedAt.getTime() + NUDGE_DELAY_MS) {
    await publishJob({ path: QUEUE_PATH, body: { userId }, notBefore: Math.ceil((user.joinedAt.getTime() + NUDGE_DELAY_MS) / 1000) });
    return skip("too_early");
  }

  const claimKey = `onboarding:nudge:${userId}`;
  if (!await redis.set(claimKey, new Date().toISOString(), "EX", 600, "NX")) return "already_claimed";
  let sent = false;
  try {
    const baseUrl = fallbackBaseUrl().replace(/\/$/, "");
    const message = renderOnboardingEmail({
      subject: "Your agents can't see your board yet",
      heading: "Connect an agent to your board",
      paragraphs: [
        "Connecting Claude Code, Cursor or any MCP client takes one command:",
        "Hypertask confirms the connection as soon as your agent says hello. Then ask it to pick up the top task on your board.",
      ],
      code: MCP_ADD_COMMAND,
      cta: { label: "Connect an agent", url: `${baseUrl}/settings/mcp` },
      unsubscribeUrl: unsubscribeUrl(userId, email),
    });
    await sendEmail({
      to: email,
      from: "Hypertask <notifications@hypertask.ai>",
      ...message,
      headers: unsubscribeHeaders(userId, email),
      idempotencyKey: `htpr-7027/user/${userId}`,
    });
    sent = true;
    void trackActivation(userId, "lifecycle_email_sent", { type: "agent_nudge" });
    const [logResult, markerResult] = await Promise.allSettled([
      prisma.logs.create({ data: { log: "agent_nudge_email_sent", type: LogType.Signup, status: Status.Normal, LoggedById: userId } }),
      redis.set(sentKey, new Date().toISOString()),
    ]);
    if (logResult.status === "rejected") console.error("[onboarding/agent-nudge] sent audit failed", logResult.reason);
    if (markerResult.status === "rejected") console.error("[onboarding/agent-nudge] sent marker failed", markerResult.reason);
    return "sent";
  } catch (error) {
    if (!sent) await redis.del(claimKey);
    throw error;
  }
}
