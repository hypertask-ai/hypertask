import { z } from "zod";
import { getAiModelOptionById } from "@/lib/aiModelOptions";
import { UNPINNABLE_MODEL_OPTION_IDS } from "@/lib/nativeAgent/modelPin";

export const roleUpdateSchema = z.strictObject({
  role: z.enum(["read", "write", "admin"]),
  teamId: z.string().trim().min(1),
});

export const patchBodySchema = z.object({
  displayName: z.string().trim().min(1).max(200).optional(),
  photoURL: z.string().nullable().optional(),
  postsToImportant: z.boolean().optional(),
  prompt: z.string().nullable().optional(),
  modelOptionId: z.string().refine((id) =>
    Boolean(getAiModelOptionById(id)) && !UNPINNABLE_MODEL_OPTION_IDS.has(id),
  ).nullable().optional(),
  revoke: z.boolean().optional(),
  revoked: z.boolean().optional(),
  archived: z.boolean().optional(),
});

export function parsePatchBody(rawBody: unknown) {
  return z.record(z.string(), z.unknown()).safeParse(rawBody);
}
