import "server-only";
import type { User } from "@prisma/client";
import { parseUserId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import { computeBoard3Tasks7dV1, type ActivationFacts } from "./activationMetric";

export async function loadActivationFacts(inputUserId: User["id"], signupAt?: Date): Promise<ActivationFacts | null> {
  const parsedUserId = parseUserId(inputUserId);
  if (!parsedUserId.ok) return null;
  const userId = parsedUserId.value;
  const joinedAt = signupAt
    ?? (await prisma.user.findUnique({ where: { id: userId }, select: { joinedAt: true } }))?.joinedAt;
  if (!joinedAt) return null;
  const window = { gte: joinedAt, lt: new Date(joinedAt.getTime() + 7 * 24 * 60 * 60 * 1000) };
  const boards = await prisma.project.findMany({
    where: { ownerId: userId, seeded: false, createdAt: window },
    select: { id: true, ownerId: true, seeded: true, createdAt: true, teamId: true },
    orderBy: { id: "asc" },
  });
  const tasks = boards.length ? await prisma.task.findMany({
    where: { projectId: { in: boards.map((board) => board.id) }, createdAt: window },
    select: { id: true, projectId: true, createdAt: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  }) : [];
  return { userId, signupAt: joinedAt, boards, tasks };
}

export async function computeActivationForUser(userId: User["id"], signupAt?: Date) {
  const facts = await loadActivationFacts(userId, signupAt);
  return facts ? computeBoard3Tasks7dV1(facts) : null;
}
