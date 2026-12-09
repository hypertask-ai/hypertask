import { getAiModelOptionById } from "@/lib/aiModelOptions";
import { UNPINNABLE_MODEL_OPTION_IDS } from "@/lib/nativeAgent/modelPin";

export type AgentUpdateBody = {
  displayName?: unknown;
  photoURL?: unknown;
  postsToImportant?: unknown;
  prompt?: unknown;
  modelOptionId?: unknown;
  revoke?: unknown;
  revoked?: unknown;
  archived?: unknown;
  visibility?: unknown;
  role?: unknown;
  teamId?: unknown;
};

export type AgentUpdateData = {
  displayName?: string;
  photoURL?: string | null;
  prompt?: string | null;
  modelOptionId?: string | null;
  archivedAt?: Date | null;
};

export type AgentUpdateParse =
  | { ok: true; data: AgentUpdateData; postsToImportant: boolean | undefined }
  | { ok: false; error: string; status: number };

const invalid = (error: string): AgentUpdateParse => ({
  ok: false,
  error,
  status: 400,
});

export function parseAgentUpdate(
  body: AgentUpdateBody,
  existing: { archivedAt: Date | null; runtimeType: string },
): AgentUpdateParse {
  const data: AgentUpdateData = {};
  if (body.archived !== undefined) {
    if (typeof body.archived !== "boolean") {
      return invalid("Invalid archived");
    }
    data.archivedAt = body.archived ? (existing.archivedAt ?? new Date()) : null;
  }
  if (typeof body.displayName === "string") {
    const d = body.displayName.trim();
    if (!d || d.length > 200) {
      return invalid("Invalid displayName");
    }
    data.displayName = d;
  }
  if (body.photoURL === null) {
    data.photoURL = null;
  } else if (
    typeof body.photoURL === "string" &&
    body.photoURL.trim().length > 0
  ) {
    data.photoURL = body.photoURL.trim();
  }
  if (body.prompt !== undefined) {
    if (existing.runtimeType !== "NATIVE") {
      return invalid("Only native agents accept instructions");
    }
    if (body.prompt === null) {
      data.prompt = null;
    } else if (typeof body.prompt === "string") {
      const p = body.prompt.trim();
      if (p.length > 8000) {
        return invalid("Instructions are too long (max 8000 chars)");
      }
      data.prompt = p.length > 0 ? p : null;
    } else {
      return invalid("Invalid prompt");
    }
  }
  if (body.modelOptionId !== undefined) {
    if (existing.runtimeType !== "NATIVE") {
      return invalid("Only native agents run on a pinned model");
    }
    if (body.modelOptionId === null) {
      data.modelOptionId = null;
    } else if (
      typeof body.modelOptionId === "string" &&
      getAiModelOptionById(body.modelOptionId) &&
      !UNPINNABLE_MODEL_OPTION_IDS.has(body.modelOptionId)
    ) {
      data.modelOptionId = body.modelOptionId;
    } else {
      return invalid("Unknown model");
    }
  }
  if (
    body.postsToImportant !== undefined &&
    typeof body.postsToImportant !== "boolean"
  ) {
    return invalid("Invalid postsToImportant");
  }
  const postsToImportant =
    typeof body.postsToImportant === "boolean" ? body.postsToImportant : undefined;
  if (Object.keys(data).length === 0 && postsToImportant === undefined) {
    return invalid("No valid fields to update");
  }
  return { ok: true, data, postsToImportant };
}
