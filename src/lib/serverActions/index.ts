"use server"
import type { TeamId, UserId } from "@/lib/ids"
import { cookies } from "next/headers"

import { taskWriterRoute } from "@/lib/constants/APIRouteConstants"
import { getInviteFromProjectId } from "@/utils/api/invite/generatePublicInviteController"
import prisma from "../prisma"
import { actionUserIdOrNull } from "./actionUser"
import { teamAiSettingsViewerWhere } from "@/utils/controllers/teams/getTeamAiSettingsForViewer"
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes"
import {
  uploadAttachmentToAICustomInstruction as uploadAttachment,
  type TUploadToAICustomInstruction,
  type TReturnAIRAGUpload,
} from "./uploadAttachmentToAICustomInstruction"


export const getTeamById = async (teamId: TeamId) => {
  const viewer = await actionUserIdOrNull()
  if (viewer === null) return null
  const team = await prisma.team.findFirst({
    relationLoadStrategy: "join",
    where: teamAiSettingsViewerWhere(viewer, undefined, teamId),
    include: {
      team_activity: true
    }
  },)
  return team
}
export const getTeamInviteUrl = async (userId: UserId, teamId: TeamId | undefined) => {
  const viewer = await actionUserIdOrNull(userId)
  if (viewer === null) return null
  userId = viewer as UserId
  if (!teamId) return "Error"

  const teamLookup = prisma.team.findUnique({ where: { id: teamId }, select: { id: true } })
  const projectLookup = prisma.project.findFirst({
    where: {
      status: "Normal",
      teamId,

      OR: [
        {
          ownerId: userId,
        },
        {
          members: {
            some: {
              userId,
              agentId: null,
            }
          }
        }
      ]
    },

    orderBy: { createdAt: "asc" }
  })
  const [teamRead, projectRead] = await Promise.allSettled([teamLookup, projectLookup])
  if (teamRead.status === "rejected") throw teamRead.reason
  if (!teamRead.value) return "Error"
  if (projectRead.status === "rejected") throw projectRead.reason
  const projectFirst = projectRead.value
  if (!projectFirst) return "Error"
  const inviteURL = await getInviteFromProjectId(projectFirst.id, userId)
  return { inviteURL: inviteURL, projectFirst }
}


export const updateUserSettingOnboarding = async (userId: UserId, state: boolean) => {
  const viewer = await actionUserIdOrNull(userId)
  if (viewer === null) return null
  userId = viewer as UserId
  const userSetting = await prisma.userSetting.update({
    where: {
      userId
    },
    data: {
      onboardingTourStatus: state,
      onboardingTutorialStatus: true
    }
  })
  return userSetting
}

export const updateUserSettingTutorial = async (userId: UserId, state: boolean) => {
  const viewer = await actionUserIdOrNull(userId)
  if (viewer === null) return null
  userId = viewer as UserId
  const userSetting = await prisma.userSetting.update({
    where: {
      userId
    },
    data: {
      onboardingTutorialStatus: state,
      onboardingTourStatus: state
    }
  })
  return userSetting
}

export const updateUserSettingTrial = async (userId: UserId, state: boolean) => {
  const viewer = await actionUserIdOrNull(userId)
  if (viewer === null) return null
  userId = viewer as UserId
  const userSetting = await prisma.userSetting.update({
    where: {
      userId
    },
    data: {
      trialStatus: state
    }
  })
  return userSetting
}




export const checkIfUserIsNew = async (userId: UserId | number) => {
  const viewer = await actionUserIdOrNull(userId)
  if (viewer === null) return null
  userId = viewer
  const [ownedTeam, teamMembership] = await Promise.all([
    prisma.team.findFirst({
      where: {
        googleAccount: {
          userId
        }
      },
      select: { id: true }
    }),
    prisma.member_Team.findFirst({
      where: {
        userId
      },
      select: { id: true }
    }),
  ])

  return !ownedTeam && !teamMembership
}

export async function taskWriterFetch(prompt: string) {
  if (await actionUserIdOrNull() === null) return null
  const isNativeTaskWriter = taskWriterRoute.startsWith("/")
  const baseUrl =
    process.env.NEXT_PUBLIC_BASEURL ||
    process.env.NEXT_PUBLIC_SITE_URL ||
    (process.env.VERCEL_URL
      ? `https://${process.env.VERCEL_URL}`
      : "http://localhost:3000")
  const cookieHeader = isNativeTaskWriter ? (await cookies()).toString() : ""

  const response = await fetch(isNativeTaskWriter ? `${baseUrl}${taskWriterRoute}` : taskWriterRoute, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
    },
    body: JSON.stringify({
      projectId: 15,
      teamId: "08f79efd-770e-4e32-9728-65e6d29ec893",
      PROMPT: prompt,
    }),
  });

  if (!response.ok) {
    throw new Error(`Error: ${response.statusText}`);
  }

  else return response
}

const uploadRefused: TReturnAIRAGUpload = { status: 403, text: "forbidden", data: null }

export const uploadAttachmentToAICustomInstruction = async (props: TUploadToAICustomInstruction): Promise<TReturnAIRAGUpload> => {
  const viewer = await actionUserIdOrNull()
  if (viewer === null) return uploadRefused
  const instruction = await prisma.aI_Custom_Instructions.findFirst({
    where: { id: props.AI_Custom_Instructions_id, project: getProjectWhere(viewer) },
    select: { id: true },
  })
  if (!instruction) return uploadRefused
  return uploadAttachment(props)
}
