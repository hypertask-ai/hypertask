import { z } from "zod";

const positiveInteger = z.string().regex(/^[1-9]\d*$/).transform(Number).refine(Number.isSafeInteger);
const trimmedId = z.string().min(1).max(128).refine((value) => value.trim() === value);

const querySchema = z.discriminatedUnion("kind", [
  z.object({ projectId: positiveInteger, kind: z.literal("user"), id: positiveInteger }),
  z.object({ projectId: positiveInteger, kind: z.literal("agent"), id: trimmedId }),
]).transform(({ projectId, ...subject }) => ({ projectId, subject }));

export const parsePersonHovercardQuery = (query: unknown) => querySchema.safeParse(query).data ?? null;
