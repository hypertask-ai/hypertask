import { AI_CHAT_AUTO_OPEN_KEYS, type AiChatAutoOpenKey } from "@/lib/aiChat/autoOpenPreferences";
import { ensureHtpr7038ModelReset } from "@/lib/ai/htpr7038ModelReset";
import type { TeamId } from "@/lib/ids";
import { readJsonBody } from "@/lib/mcp/readJsonBody";
import { loadCurrentUser } from "@/lib/auth/currentUser";
import { isFeatureEnabled } from "@/lib/flags";
import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import prisma from "@/lib/prisma";
import {
  DisplayAvatar,
  MentionPreference,
  Prisma,
  ScrollSetting,
} from "@prisma/client";
import {
  fetchUserPreferenceController,
  invalidateUserPreferenceCache,
} from "@/utils/controllers/users/fetch_preferences";
import {
  mergeAiModelPreferenceUpdates,
  isAiModelPreferenceSurface,
  type TAiModelPreferences,
  type TAiModelPreferencesBySurface,
} from "@/lib/aiModelPreferences";
import {
  aiImageModelDefinitions,
  AUTO_MODEL_OPTION_ID,
  getAiModelOptionById,
} from "@/lib/aiModelOptions";
import { sanitizeRichHtml } from "@/utils/helperFunctions/sanitizeRichHtml";
import { isDictationLanguage } from "@/lib/dictationProvider";
import {
  isBoardSortMode,
  type BoardSortMode,
} from "@/lib/configs/boardSortMode.config";
import { HTPR_9004_THINKING_EFFORT_FLAG } from "@/lib/flags/definitions/htpr-9004-thinking-effort";
import { isAiThinkingEffort } from "@/lib/aiThinkingPreference";
import { isAllTasksDateRange } from "@/lib/configs/allTasks.config";
import type { ISnippet } from "@/lib/snippets";
import {
  applyCalendarViewsOperation,
  DEFAULT_CALENDAR_VIEWS,
  isCalendarViewsOperation,
  sanitizeCalendarViewsPreference,
  type CalendarViewsOperation,
} from "@/models/Calendar/model";

export const runtime = "nodejs";

const MAX_CALENDAR_VIEW_WRITE_ATTEMPTS = 3;

class InvalidCalendarViewsOperationError extends Error {}

const AI_CHAT_UNSET_FILLS: Record<AiChatAutoOpenKey, (value: boolean) => Prisma.Sql> = {
  aiChatOpenNewTickets: (value) =>
    Prisma.sql`"aiChatOpenNewTickets" = COALESCE("aiChatOpenNewTickets", ${value}::boolean)`,
  aiChatOpenTickets: (value) =>
    Prisma.sql`"aiChatOpenTickets" = COALESCE("aiChatOpenTickets", ${value}::boolean)`,
  aiChatOpenBoards: (value) =>
    Prisma.sql`"aiChatOpenBoards" = COALESCE("aiChatOpenBoards", ${value}::boolean)`,
};

function unsetPreferenceAssignments(
  boardSortMode: BoardSortMode | undefined,
  aiChatOpen: Partial<Record<AiChatAutoOpenKey, boolean>>,
): Prisma.Sql[] | null {
  const aiChatKeys = AI_CHAT_AUTO_OPEN_KEYS.filter((key) => aiChatOpen[key] !== undefined);
  if (aiChatKeys.length + (boardSortMode ? 1 : 0) < 2) return null;
  if (!aiChatKeys.every((key) => Object.hasOwn(AI_CHAT_UNSET_FILLS, key))) return null;
  const assignments = aiChatKeys.flatMap((key) => {
    const value = aiChatOpen[key];
    return value === undefined ? [] : [AI_CHAT_UNSET_FILLS[key](value)];
  });
  return boardSortMode
    ? [Prisma.sql`"boardSortMode" = COALESCE("boardSortMode", ${boardSortMode}::text)`, ...assignments]
    : assignments;
}

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

async function getCurrentUserFromCookies() {
  try {
    const cookieStore = await cookies();
    const userCookie = cookieStore.get("nookies_user");
    if (!userCookie?.value) return null;
    return JSON.parse(userCookie.value) as { id?: number };
  } catch (error: any) {
    console.log("🚀 ~ getCurrentUserFromCookies ~ error:", error);
    return null;
  }
}

export async function GET(request: NextRequest) {
  try {
    const currentUser = await loadCurrentUser(request.headers).catch((error: unknown) => {
      console.warn("[users/preferences] GET current user lookup failed", { errorName: error instanceof Error ? error.name : "unknown" });
      return null;
    });
    const user = currentUser
      ? { id: currentUser.userId }
      : await getCurrentUserFromCookies();
    if (!user?.id) {
      return NextResponse.json(
        { success: false, error: "Unauthorized" },
        { status: 401 },
      );
    }

    const response = await fetchUserPreferenceController(user.id);
    return NextResponse.json(
      {
        success: true,
        settings: { ...response.res },
      },
      { status: response.status },
    );
  } catch (error) {
    console.log("🚀 ~ GET [users/preferences] ~ error:", error);
    return NextResponse.json(
      {
        success: false,
        error: "Internal server error",
        settings: {
          displayAvatar: "Hidden",
          commentsStacked: false,
          shareReadReceipts: false,
          scrollSetting: "Bottom",
          notification: false,
          notificationPreference: "direct",
          aiModelPreferences: null,
          snippets: [],
          muteAnnouncements: false,
          playGifs: true,
          autoDescriptionSuggestions: true,
          dictationLanguage: "en",
          inboxAdvanceOnSend: true,
          inboxSplitsOverflowHidden: false,
          emojiFrequency: null,
          calendarViews: null,
          aiChatOpenNewTickets: null,
          aiChatOpenTickets: null,
          aiChatOpenBoards: null,
          leftSidebarHidden: false,
        },
      },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const currentUser = await loadCurrentUser(request.headers).catch((error: unknown) => {
      console.warn("[users/preferences] POST current user lookup failed", { errorName: error instanceof Error ? error.name : "unknown" });
      return null;
    });
    const user = currentUser
      ? { id: currentUser.userId }
      : await getCurrentUserFromCookies();
    if (!user?.id) {
      return NextResponse.json(
        { success: false, error: "Unauthorized" },
        { status: 401 },
      );
    }

    const userId = user.id;
    const [modelResetResult, bodyReadResult] = await Promise.allSettled([
      ensureHtpr7038ModelReset(userId),
      readJsonBody<Record<string, unknown>>(request, {
        invalidJson: () => NextResponse.json({ success: false, error: "Invalid JSON" }, { status: 400 }),
        invalidObject: () => NextResponse.json({ success: false, error: "Invalid preferences" }, { status: 400 }),
      }),
    ]);
    const modelReset = settledValue(modelResetResult);
    let body: Record<string, unknown>;
    const bodyResult = settledValue(bodyReadResult);
    if (!bodyResult.ok) return bodyResult.response;
    body = bodyResult.body;

    let calendarViewsOperation: CalendarViewsOperation | undefined;
    if (body.calendarViews !== undefined) {
      return NextResponse.json(
        { success: false, error: "Invalid calendar views" },
        { status: 400 },
      );
    }
    if (body.calendarViewsOperation !== undefined) {
      if (!isCalendarViewsOperation(body.calendarViewsOperation)) {
        return NextResponse.json(
          { success: false, error: "Invalid calendar view operation" },
          { status: 400 },
        );
      }
      calendarViewsOperation = body.calendarViewsOperation;
    }

    const data: {
      displayAvatar?: DisplayAvatar;
      commentsStacked?: boolean;
      shareReadReceipts?: boolean;
      scrollSetting?: ScrollSetting;
      notification?: boolean;
      notificationPreference?: MentionPreference;
      aiModelPreferences?: Prisma.InputJsonValue;
      snippets?: ISnippet[];
      muteAnnouncements?: boolean;
      playGifs?: boolean;
      autoDescriptionSuggestions?: boolean;
      dictationLanguage?: string;
      inboxAdvanceOnSend?: boolean;
      inboxSplitsOverflowHidden?: boolean;
      emojiFrequency?: Prisma.InputJsonValue;
      allTasksDateRange?: string;
      boardSortMode?: BoardSortMode;
      aiChatOpenNewTickets?: boolean;
      aiChatOpenTickets?: boolean;
      aiChatOpenBoards?: boolean;
      cardParts?: Prisma.InputJsonValue;
      leftSidebarHidden?: boolean;
    } = {};
    const readExistingUserSetting = async () =>
      prisma.userSetting.findUnique({
        where: { userId: user.id },
        select: { aiModelPreferences: true, emojiFrequency: true },
      });
    let existingUserSettingPromise:
      | ReturnType<typeof readExistingUserSetting>
      | undefined;
    const getExistingUserSetting = () =>
      (existingUserSettingPromise ??= readExistingUserSetting());

    for (const key of AI_CHAT_AUTO_OPEN_KEYS) {
      if (Object.hasOwn(body, key) && typeof body[key] !== "boolean") {
        return NextResponse.json({ success: false, error: "Invalid AI chat auto-open preference" }, { status: 400 });
      }
    }
    if (AI_CHAT_AUTO_OPEN_KEYS.some((key) => Object.hasOwn(body, key))) {
      for (const key of AI_CHAT_AUTO_OPEN_KEYS) {
        if (typeof body[key] === "boolean") data[key] = body[key];
      }
    }
    const aiChatOpenIfUnset: Partial<Record<AiChatAutoOpenKey, boolean>> = {};
    if (body.aiChatOpenIfUnset !== undefined) {
      const requested = body.aiChatOpenIfUnset;
      const valid =
        !!requested &&
        typeof requested === "object" &&
        !Array.isArray(requested) &&
        Object.entries(requested).every(
          ([key, value]) =>
            (AI_CHAT_AUTO_OPEN_KEYS as readonly string[]).includes(key) &&
            typeof value === "boolean",
        );
      if (!valid) {
        return NextResponse.json({ success: false, error: "Invalid AI chat auto-open preference" }, { status: 400 });
      }
      Object.assign(aiChatOpenIfUnset, requested);
    }

    if (body.displayAvatar !== undefined) {
      data.displayAvatar = body.displayAvatar as DisplayAvatar;
    }
    if (body.commentsStacked !== undefined) {
      data.commentsStacked = body.commentsStacked as boolean;
    }
    if (body.shareReadReceipts !== undefined) {
      if (typeof body.shareReadReceipts !== "boolean") {
        return NextResponse.json(
          { success: false, error: "Invalid read receipts preference" },
          { status: 400 },
        );
      }
      data.shareReadReceipts = body.shareReadReceipts;
    }
    if (body.scrollSetting !== undefined) {
      data.scrollSetting = body.scrollSetting as ScrollSetting;
    }
    if (body.notification !== undefined) {
      data.notification = body.notification as boolean;
    }
    if (body.muteAnnouncements !== undefined) {
      data.muteAnnouncements = body.muteAnnouncements as boolean;
    }
    if (body.playGifs !== undefined) {
      data.playGifs = body.playGifs as boolean;
    }
    if (body.autoDescriptionSuggestions !== undefined) {
      if (typeof body.autoDescriptionSuggestions !== "boolean") {
        return NextResponse.json(
          { success: false, error: "Invalid description suggestion preference" },
          { status: 400 },
        );
      }
      data.autoDescriptionSuggestions = body.autoDescriptionSuggestions;
    }
    if (Object.hasOwn(body, "inboxSplitsOverflowHidden")) {
      if (typeof body.inboxSplitsOverflowHidden !== "boolean") {
        return NextResponse.json(
          { success: false, error: "Invalid inbox split layout" },
          { status: 400 },
        );
      }
      data.inboxSplitsOverflowHidden = body.inboxSplitsOverflowHidden;
    }
    if (Object.hasOwn(body, "leftSidebarHidden")) {
      if (typeof body.leftSidebarHidden !== "boolean") {
        return NextResponse.json(
          { success: false, error: "Invalid left sidebar preference" },
          { status: 400 },
        );
      }
      data.leftSidebarHidden = body.leftSidebarHidden;
    }
    if (body.inboxAdvanceOnSend !== undefined) {
      data.inboxAdvanceOnSend = body.inboxAdvanceOnSend as boolean;
    }
    if (body.boardSortMode !== undefined) {
      if (!isBoardSortMode(body.boardSortMode)) {
        return NextResponse.json(
          { success: false, error: "Invalid board sort mode" },
          { status: 400 },
        );
      }
      data.boardSortMode = body.boardSortMode;
    }
    let boardSortModeIfUnset: BoardSortMode | undefined;
    if (body.boardSortModeIfUnset !== undefined) {
      if (!isBoardSortMode(body.boardSortModeIfUnset)) {
        return NextResponse.json(
          { success: false, error: "Invalid board sort mode" },
          { status: 400 },
        );
      }
      boardSortModeIfUnset = body.boardSortModeIfUnset;
    }
    if (body.allTasksDateRange !== undefined) {
      if (!isAllTasksDateRange(body.allTasksDateRange)) {
        return NextResponse.json(
          { success: false, error: "Invalid date range" },
          { status: 400 },
        );
      }
      data.allTasksDateRange = body.allTasksDateRange;
    }
    if (body.cardParts !== undefined) {
      const parts = body.cardParts;
      const valid =
        !!parts &&
        typeof parts === "object" &&
        !Array.isArray(parts) &&
        Object.keys(parts).length <= 20 &&
        Object.entries(parts).every(
          ([part, shown]) => part.length <= 40 && typeof shown === "boolean",
        );
      if (!valid) {
        return NextResponse.json(
          { success: false, error: "Invalid card parts" },
          { status: 400 },
        );
      }
      data.cardParts = parts as Prisma.InputJsonValue;
    }
    if (body.dictationLanguage !== undefined) {
      if (!isDictationLanguage(body.dictationLanguage)) {
        return NextResponse.json(
          { success: false, error: "Invalid dictation language" },
          { status: 400 },
        );
      }
      data.dictationLanguage = body.dictationLanguage;
    }
    if (body.notificationPreference !== undefined) {
      data.notificationPreference =
        body.notificationPreference as MentionPreference;
    }

    if (body.aiModelPreferences !== undefined) {
      if (
        !body.aiModelPreferences ||
        typeof body.aiModelPreferences !== "object" ||
        Array.isArray(body.aiModelPreferences)
      ) {
        return NextResponse.json(
          { success: false, error: "Invalid AI model preferences" },
          { status: 400 },
        );
      }

      const preferenceUpdates = Object.entries(body.aiModelPreferences);
      const invalidPreference = preferenceUpdates.find(([surface, optionId]) => {
        if (!isAiModelPreferenceSurface(surface) || typeof optionId !== "string") return true;
        if (surface === "imageGeneration") {
          return !aiImageModelDefinitions.some((model) => model.key === optionId);
        }
        if (getAiModelOptionById(optionId)) return false;
        if (optionId === AUTO_MODEL_OPTION_ID) return false;
        return true;
      });

      if (invalidPreference) {
        return NextResponse.json(
          { success: false, error: "Invalid AI model preference" },
          { status: 400 },
        );
      }

      const teamId = body.aiModelPreferencesTeamId;
      if (
        teamId !== undefined &&
        ((typeof teamId !== "string" && typeof teamId !== "number") ||
          !String(teamId).trim())
      ) {
        return NextResponse.json(
          { success: false, error: "Invalid AI model preference team" },
          { status: 400 },
        );
      }

      if (preferenceUpdates.length > 0 && modelReset === "failed") {
        return NextResponse.json(
          { success: false, error: "Model preferences are temporarily unavailable. Please retry." },
          { status: 503 },
        );
      }

      const existing = await getExistingUserSetting();
      data.aiModelPreferences = mergeAiModelPreferenceUpdates(
        existing?.aiModelPreferences as TAiModelPreferences | null | undefined,
        Object.fromEntries(
          preferenceUpdates as [string, string][],
        ) as TAiModelPreferencesBySurface,
        teamId as TeamId | undefined,
      ) as Prisma.InputJsonValue;
    }

    if (
      body.aiThinkingPreference !== undefined &&
      (await isFeatureEnabled(HTPR_9004_THINKING_EFFORT_FLAG, user.id))
    ) {
      const { enabled, effort } = (body.aiThinkingPreference ?? {}) as Record<string, unknown>;
      if (typeof enabled !== "boolean" || !isAiThinkingEffort(effort)) {
        return NextResponse.json(
          { success: false, error: "Invalid AI thinking preference" },
          { status: 400 },
        );
      }
      const stored =
        (data.aiModelPreferences as unknown as TAiModelPreferences | undefined) ??
        ((await getExistingUserSetting())?.aiModelPreferences as TAiModelPreferences | null | undefined);
      data.aiModelPreferences = {
        ...(stored ?? {}),
        thinking: { enabled, effort },
      } as Prisma.InputJsonValue;
    }

    if (body.snippets !== undefined) {
      if (!Array.isArray(body.snippets) || body.snippets.length > 200) {
        return NextResponse.json(
          { success: false, error: "Invalid snippets" },
          { status: 400 },
        );
      }

      const ids = new Set<string>();
      let totalContentLength = 0;
      const snippets: ISnippet[] = [];

      for (const value of body.snippets) {
        if (!value || typeof value !== "object" || Array.isArray(value)) {
          return NextResponse.json(
            { success: false, error: "Invalid snippet" },
            { status: 400 },
          );
        }

        const snippet = value as Record<string, unknown>;
        const title = typeof snippet.title === "string" ? snippet.title.trim() : "";
        const content = typeof snippet.content === "string" ? snippet.content : "";
        const createdAt =
          typeof snippet.createdAt === "string" ? new Date(snippet.createdAt) : null;

        if (
          typeof snippet.id !== "string" ||
          snippet.id.length < 1 ||
          snippet.id.length > 100 ||
          ids.has(snippet.id) ||
          !title ||
          title.length > 120 ||
          !content ||
          content.length > 100_000 ||
          !createdAt ||
          Number.isNaN(createdAt.getTime())
        ) {
          return NextResponse.json(
            { success: false, error: "Invalid snippet" },
            { status: 400 },
          );
        }

        const sanitizedContent = sanitizeRichHtml(content);
        const hasContent =
          sanitizedContent.replace(/<[^>]*>/g, "").trim().length > 0 ||
          /<(img|hr)\b/i.test(sanitizedContent);
        totalContentLength += sanitizedContent.length;

        if (!hasContent || totalContentLength > 2_000_000) {
          return NextResponse.json(
            { success: false, error: "Invalid snippet content" },
            { status: 400 },
          );
        }

        ids.add(snippet.id);
        snippets.push({
          id: snippet.id,
          title,
          content: sanitizedContent,
          createdAt: createdAt.toISOString(),
        });
      }

      data.snippets = snippets;
    }

    if (body.emojiFrequency !== undefined) {
      const map = body.emojiFrequency;
      if (!map || typeof map !== "object" || Array.isArray(map)) {
        return NextResponse.json(
          { success: false, error: "Invalid emoji frequency" },
          { status: 400 },
        );
      }
      const entries = Object.entries(map as Record<string, unknown>);
      if (entries.length > 200) {
        return NextResponse.json(
          { success: false, error: "Invalid emoji frequency" },
          { status: 400 },
        );
      }
      for (const [key, value] of entries) {
        if (
          typeof key !== "string" ||
          key.length < 1 ||
          key.length > 100 ||
          typeof value !== "number" ||
          !Number.isFinite(value) ||
          value < 0
        ) {
          return NextResponse.json(
            { success: false, error: "Invalid emoji frequency" },
            { status: 400 },
          );
        }
      }
      const existing = await getExistingUserSetting();
      const prev =
        existing?.emojiFrequency &&
        typeof existing.emojiFrequency === "object" &&
        !Array.isArray(existing.emojiFrequency)
          ? (existing.emojiFrequency as Record<string, number>)
          : {};
      const merged: Record<string, number> = { ...prev };
      for (const [key, value] of entries) {
        const current = typeof merged[key] === "number" ? merged[key] : 0;
        merged[key] = Math.max(current, value as number);
      }
      let capped: Record<string, number> = merged;
      const mergedKeys = Object.keys(merged);
      if (mergedKeys.length > 200) {
        capped = Object.fromEntries(
          mergedKeys
            .sort((a, b) => merged[b] - merged[a])
            .slice(0, 200)
            .map((key) => [key, merged[key]]),
        );
      }
      data.emojiFrequency = capped as Prisma.InputJsonValue;
    }

    const select = {
      displayAvatar: true,
      commentsStacked: true,
      shareReadReceipts: true,
      scrollSetting: true,
      notification: true,
      notificationPreference: true,
      aiModelPreferences: true,
      snippets: true,
      muteAnnouncements: true,
      playGifs: true,
      autoDescriptionSuggestions: true,
      dictationLanguage: true,
      inboxAdvanceOnSend: true,
      inboxSplitsOverflowHidden: true,
      emojiFrequency: true,
      calendarViews: true,
      allTasksDateRange: true,
      boardSortMode: true,
      aiChatOpenNewTickets: true,
      aiChatOpenTickets: true,
      aiChatOpenBoards: true,
      cardParts: true,
      leftSidebarHidden: true,
    } as const;
    const updateWithCalendarOperation = async () => {
      for (
        let attempt = 0;
        attempt < MAX_CALENDAR_VIEW_WRITE_ATTEMPTS;
        attempt += 1
      ) {
        try {
          return await prisma.$transaction(
            async (tx) => {
              const existing = await tx.userSetting.findUnique({
                where: { userId: user.id },
                select: { calendarViews: true },
              });
              const current =
                sanitizeCalendarViewsPreference(existing?.calendarViews) ??
                DEFAULT_CALENDAR_VIEWS;
              const next = applyCalendarViewsOperation(
                current,
                calendarViewsOperation!,
              );
              if (!next) {
                throw new InvalidCalendarViewsOperationError();
              }

              return tx.userSetting.update({
                where: { userId: user.id },
                data: {
                  ...data,
                  calendarViews: next as Prisma.InputJsonValue,
                },
                select,
              });
            },
            { isolationLevel: "Serializable" },
          );
        } catch (error: any) {
          if (
            error?.code !== "P2034" ||
            attempt === MAX_CALENDAR_VIEW_WRITE_ATTEMPTS - 1
          ) {
            throw error;
          }
        }
      }
      throw new Error("Unable to save calendar views");
    };
    const unsetAssignments = typeof prisma.$executeRaw === "function"
      ? unsetPreferenceAssignments(boardSortModeIfUnset, aiChatOpenIfUnset)
      : null;
    if (unsetAssignments) {
      await prisma.$executeRaw(
        Prisma.sql`UPDATE "UserSetting" SET ${Prisma.join(unsetAssignments, ", ")} WHERE "userId" = ${user.id}`,
      );
    } else {
      if (boardSortModeIfUnset) {
        await prisma.userSetting.updateMany({
          where: { userId: user.id, boardSortMode: null },
          data: { boardSortMode: boardSortModeIfUnset },
        });
      }
      for (const key of AI_CHAT_AUTO_OPEN_KEYS) {
        const value = aiChatOpenIfUnset[key];
        if (value === undefined) continue;
        const stillUnset = { userId: user.id, [key]: null } as Prisma.UserSettingWhereInput;
        const fill = { [key]: value } as Prisma.UserSettingUpdateManyMutationInput;
        await prisma.userSetting.updateMany({ where: stillUnset, data: fill });
      }
    }
    const result = calendarViewsOperation
      ? await updateWithCalendarOperation()
      : await prisma.userSetting.update({
          where: { userId: user.id },
          data,
          select,
        });

    await invalidateUserPreferenceCache(user.id);

    return NextResponse.json({
      success: true,
      settings: { ...result },
    });
  } catch (error) {
    if (error instanceof InvalidCalendarViewsOperationError) {
      return NextResponse.json(
        { success: false, error: "Invalid calendar view operation" },
        { status: 400 },
      );
    }
    console.log("🚀 ~ POST [users/preferences] ~ error:", error);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 },
    );
  }
}

export const PATCH = POST;
