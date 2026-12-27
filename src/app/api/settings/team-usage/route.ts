import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { getServerCookieUser } from "@/lib/auth/serverUser";
import prisma from "@/lib/prisma";
import { gatewayBillingPeriodRange } from "../ai-usage/gatewayUsage";
import type { TeamId } from "@/lib/ids";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const user = await getServerCookieUser();

  if (!user) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }

  try {
    if (typeof prisma.$queryRaw === "function") {
      const { startDate, endDate } = gatewayBillingPeriodRange();
      const rangeStart = new Date(`${startDate}T00:00:00.000Z`);
      const rangeEnd = new Date(`${endDate}T23:59:59.999Z`);
      const rows = await prisma.$queryRaw<Array<{ teamId: TeamId | string; total: bigint | number }>>(Prisma.sql`
        SELECT
          u."teamId" AS "teamId",
          COALESCE(SUM(u."totalTokens"), 0)::bigint AS total
        FROM "AiUsage" u
        INNER JOIN (
          SELECT DISTINCT p."teamId" AS id
          FROM "Project" p
          WHERE p."teamId" IS NOT NULL
            AND p.status = 'Normal'::"Status"
            AND (
              p."ownerId" = ${user.id}
              OR EXISTS (
                SELECT 1 FROM "Member" m
                WHERE m."projectId" = p.id AND m."userId" = ${user.id}
              )
            )
        ) accessible_teams ON accessible_teams.id = u."teamId"
        WHERE u."createdAt" >= ${rangeStart}
          AND u."createdAt" <= ${rangeEnd}
        GROUP BY u."teamId"
      `);
      const usage: Record<string, number> = {};
      for (const row of rows) {
        if (row.teamId) usage[row.teamId] = Number(row.total ?? 0);
      }
      return NextResponse.json({ usage });
    }

    const teams = await prisma.team.findMany({
      where: {
        projects: {
          some: {
            status: "Normal",
            OR: [
              { ownerId: user.id },
              { members: { some: { userId: user.id } } },
            ],
          },
        },
      },
      select: { id: true },
    });

    const teamIds = teams.map((team) => team.id);
    if (teamIds.length === 0) {
      return NextResponse.json({ usage: {} });
    }

    const { startDate, endDate } = gatewayBillingPeriodRange();

    const rows = await prisma.aiUsage.groupBy({
      by: ["teamId"],
      where: {
        teamId: { in: teamIds },
        createdAt: {
          gte: new Date(`${startDate}T00:00:00.000Z`),
          lte: new Date(`${endDate}T23:59:59.999Z`),
        },
      },
      _sum: { totalTokens: true },
    });

    const usage: Record<string, number> = {};
    for (const row of rows) {
      if (row.teamId) usage[row.teamId] = row._sum.totalTokens ?? 0;
    }

    return NextResponse.json({ usage });
  } catch (error) {
    console.error("Error loading team usage:", error);
    return NextResponse.json({ usage: {} });
  }
}
