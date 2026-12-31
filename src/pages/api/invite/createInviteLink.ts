import { assertAgentBoardInviteScope } from "@/lib/mcp/agents/delegatedAccess";
import type { AgentId, ProjectId, UserId } from "@/lib/ids";
import type { Prisma } from "@prisma/client";
import { enqueueOutsideSaveAndProcessSoon, processAnalyticsIntentSoon } from "@/lib/telemetry/analyticsIntents";
import { enqueueInviteSent, enqueueMemberJoined, type Invitation } from "@/lib/telemetry/inviteAnalytics";
import { NextApiHandler, NextApiRequest, NextApiResponse } from "next";
import { LogType, Status } from "@prisma/client";
import { CreateLogInput, IMember, IViewType } from "@/models/model";
import createLog from "@/utils/controllers/logs/createLog";

import prisma from "@/lib/prisma";
import { logPersonal } from "@/utils/controllers/logs/quietPersonalLog";
import { getProjectViewInclude } from "@/utils/controllers/projects/getAll";
import { getViewFromProject } from "@/utils/helperFunctions/Views/ViewsHelperFunctions";
import { sendEmailNotification } from "@/utils/controllers/notifications/sendNotification";
import { GUEST_FORBIDDEN_MESSAGE, isGuestRequest } from "@/lib/demo/guestGuard";
import { getSessionUser, type SessionUser } from "@/lib/auth/getSessionUser";
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import getMemberAndOwner from "@/utils/controllers/getMemberAndOwnerForBoard";
import { unverifiedEmailAccount } from "@/lib/auth/unverifiedEmailAccount";

const handler: NextApiHandler = async (
  req: NextApiRequest,
  res: NextApiResponse,
) => {
  if (req.method === "POST") {
    if (await isGuestRequest(req)) {
      return res.status(403).json({ message: GUEST_FORBIDDEN_MESSAGE });
    }
    const session = await getSessionUser(
      new Headers(req.headers as Record<string, string>),
    );
    if (!session) return res.status(401).json({ message: "Unauthorized" });
    const { userId: bodyUserId, projectId, emails } = req.body;
    if (bodyUserId != null && Number(bodyUserId) !== session.userId) {
      return res.status(403).json({ message: "Forbidden" });
    }
    const parsedProjectId = Number(projectId);
    if (!Number.isInteger(parsedProjectId) || !emails) {
      return res.status(400).json({ message: "Missing required information" });
    }
    const access = await sessionCanManageProjectInvites(
      session,
      parsedProjectId,
    );
    if (access === "missing") {
      return res.status(404).json({ message: "Project not found" });
    }
    if (access !== "ok") return res.status(403).json({ message: "Forbidden" });

    const result = await addMemberController(session.userId, parsedProjectId, emails, session.agentId, session.teamScope);
    res.status(result?.status).json(result?.json)
  } else {
    res.status(405).json({ message: "Method not allowed" });
  }
};

async function sessionCanManageProjectInvites(session: SessionUser, projectId: number) {
  const project = await prisma.project.findFirst({
    where: { id: projectId, status: "Normal", ...((session.agentId || session.teamScope) ? projectContentAccessWhere(session.userId, session.agentId, session.teamScope) : {}) },
    select: { id: true },
  });
  if (!project) return "missing";
  const allowed = await getMemberAndOwner(projectId);
  return Array.isArray(allowed) && allowed.includes(session.userId) ? "ok" : "forbidden";
}

export const addMemberController = async (
  userId: number,
  projectId: number,
  emails: string[],
  actingAgentId?: string | null,
  teamScope?: SessionUser["teamScope"],
) => {
  if ((await unverifiedEmailAccount(userId as UserId)) !== "allowed") return { status: 403, json: { message: "Please confirm your email before inviting people." } };
  try {
    const currentProject = await prisma.project.findFirst({
      relationLoadStrategy: "join",
      where: {
        id: projectId,
        status: "Normal",
        ...projectContentAccessWhere(userId, actingAgentId, teamScope),
      },
      include: {
        members: {
          include: {
            user: {
              select: {
                email: true,
              },
            },
          },
        },
        owner: true,
        team: true,
        ai_custom_instructions: true,
        project_view: getProjectViewInclude({
          currentUserId: userId,
        }),
      },
    });
    if (!currentProject) throw "Project not found";

    const { emailExists, teamMemberEmails, emailsToInvite } =
      await invitedAndExistingEmails({ projectId, currentProject, emails });

    if (emailExists)
      return {
        status: 400,
        json: "User already part of board",
      };

    for (const email of emailsToInvite) {
      console.log("Running invite procedure for the following email: ", email);
      if (currentProject?.owner.email === email) return {status: 201, json: "Cannot add owner email"};

      const isInTeamAlready = teamMemberEmails.includes(email);
      console.log("Team membership checked", { isInTeamAlready });

      if (!isInTeamAlready) await sendInviteToNonMember(userId, projectId, email, actingAgentId);
      else await sendInviteToAlreadyExistingMember(email, currentProject.id, userId, actingAgentId);
    }

    return {
      status: 200,
      json: emailsToInvite,
    };
  } catch (error) {
    if (actingAgentId) throw error;
    console.log("🚀 ~ addMemberController ~ error:", error)
    prisma.invite.deleteMany({
      where: { projectId },
    });
    return {
      status: 400,
      json: { message: JSON.stringify(error) },
    };
  }
};

async function sendInviteToNonMember(
  userId: number,
  projectId: number,
  email: string,
  actingAgentId?: string | null,
) {
  console.log("User isn't in the team, sending invite to join team");
  const createInvite = (database: Pick<Prisma.TransactionClient, "invite">) => database.invite.create({
    relationLoadStrategy: "join",
    data: {
      userId,
      projectId,
      key: "SOME-KEY",
      uses: 1,
      emails: [email],
      expired: false,
    },
    include: {
      invitedBy: { include: { userPicture: { select: { nameSet: true, displayName: true } } } },
      project: {
        select: {
          project_view: getProjectViewInclude({
            currentUserId: userId,
          }),
          title: true,
          team: {
            select: {
              id: true,
              title: true,
            },
          },
        },
      },
    },
  });
  const invite = actingAgentId
    ? await prisma.$transaction(async (tx) => {
        await assertAgentBoardInviteScope(tx.member, projectId as ProjectId, userId as UserId, actingAgentId as AgentId | null | undefined);
        return createInvite(tx);
      }, { isolationLevel: "Serializable" })
    : await createInvite(prisma);
  let viewSlug: string | undefined;
  const activeView = getViewFromProject(invite.project);
  viewSlug = setViewSlug(activeView);

  const inviteLink = await generateInviteLink(
    invite.id,
    projectId,
    invite.project.title ?? "",
    viewSlug,
    userId,
  );
  const createLogBody: CreateLogInput = {
    log: `${invite.invitedBy.displayName} sent an invite to "${email}" for board "${invite.project?.title}"`,
    type: LogType.Invite,
    status: Status.Normal,
    LoggedById: userId,
  };
  createLog(createLogBody);
  createNotification(email, inviteLink, userId, invite.id, projectId);
  const sent = await sendEmailNotification("Invite", {
    sender: invite.invitedBy.displayName ?? "",
    senderUserId: userId,
    senderEmail: invite.invitedBy.email,
    senderName: invite.invitedBy.userPicture?.nameSet
      ? invite.invitedBy.userPicture.displayName ?? undefined
      : undefined,
    recipient: email,
    title: invite.project.title ?? "",
    link: inviteLink,
  });
  if (sent) await enqueueOutsideSaveAndProcessSoon(() => enqueueInviteSent(prisma, invite as typeof invite & Invitation, "email", invite.userId));
}

export const generateInviteLink = async (
  inviteId: string,
  projectId: number,
  projectName: string,
  viewSlug: string | undefined,
  _userId: number,
) => {
  const baseURL = String(process.env.NEXT_PUBLIC_BASEURL);
  const params = new URLSearchParams({
    key: inviteId,
    project: projectName,
    projectId: String(projectId),
  });
  if (viewSlug) params.set("view", viewSlug);
  return `${baseURL}/invite?${params}`;
};

export const setViewSlug = (activeView: IViewType | undefined) =>
  activeView &&
  activeView.type === "Applied" &&
  activeView.view.visibility === "Public"
    ? activeView.view.slug
    : undefined;

export const createNotification = async (
  email: string,
  inviteLink: string,
  fromUserId: number,
  inviteId: string,
  projectId: number,
) => {
  const invitedUser = await prisma.user.findFirst({
    where: { email: email },
  });
  await logPersonal(invitedUser?.id ?? null, "createNotification invitedUser", { userId: invitedUser?.id ?? null, email: invitedUser?.email ?? null, }, invitedUser);
  if (!invitedUser) return false;

  const inviterRow = createUserNotificationInvite(fromUserId);
  const [notification, userIdBy, userIdTo] = await Promise.all([
    prisma.notification.create({
      data: {
        type: "Invited",
        fromUserId: fromUserId,
        userId: invitedUser.id,
        projectId,
        taskId: null,
      },
    }),
    inviterRow,
    invitedUser.id === fromUserId ? inviterRow : createUserNotificationInvite(invitedUser.id),
  ]);
  console.log("🚀 ~ createNotification ~ notification:", notification);

  const notification_invite = await prisma.notification_Invite.create({
    data: {
      userIdBy: userIdBy,
      userIdTo: userIdTo,
      inviteId,
      inviteURL: inviteLink,
      notificationId: notification.id,
    },
  });
  console.log(
    "🚀 ~ createNotification ~ notification_invite:",
    notification_invite,
  );
  await prisma.notification.update({
    where: { id: notification.id },
    data: { notification_inviteId: notification_invite.id },
  });

  return true;
};

const createUserNotificationInvite = async (userId: number) => {
  const check = await prisma.user_Notification_Invites.findFirst({
    where: { userId: userId },
    select: { id: true },
  });
  if (check) return check.id;
  const user_notification_invites =
    await prisma.user_Notification_Invites.create({
      data: {
        userId,
      },
      select: { id: true },
    });
  console.log(
    "🚀 ~ createUserNotificationInvite ~ user_notification_invites:",
    user_notification_invites,
  );
  return user_notification_invites.id;
};

const sendInviteToAlreadyExistingMember = async (
  email: string,
  projectId: number,
  inviterUserId: number,
  actingAgentId?: string | null,
) => {
  const user = await prisma.user.findFirst({ where: { email }, select: { id: true } });
  if (user) {
    const { member, analyticsKey } = await prisma.$transaction(async (tx) => {
      await assertAgentBoardInviteScope(tx.member, projectId as ProjectId, inviterUserId as UserId, actingAgentId as AgentId | null | undefined);
      const member = await tx.member.create({
        relationLoadStrategy: "join",
        data: {
          userId: user.id,
          projectId: projectId,
        },
        include: {
          user: true,
        },
      });
      const analyticsKey = await enqueueMemberJoined(tx, member.id, user.id as UserId, projectId as ProjectId, null, inviterUserId);
      return { member, analyticsKey };
    }, actingAgentId ? { isolationLevel: "Serializable" } : undefined);
    processAnalyticsIntentSoon(analyticsKey);
    console.log("Member created: ", member);
  }
};

const checkTeamMemberEmails = async (teamId: string) => {
  const team = await prisma.team.findFirst({
    relationLoadStrategy: "join",
    where: {
      id: teamId,
    },
    include: {
      googleAccount: {
        select: {
          userId: true,
        },
      },
      members: {
        select: { user: { select: { email: true } } },
      },
    },
  });

  const ownerEmail = await prisma.user.findUnique({
    where: {
      id: team?.googleAccount.userId,
    },
    select: {
      email: true,
    },
  });

  const teamMembersEmails = [
    ownerEmail?.email ?? null,
    ...(team?.members.flatMap((x) => x.user.email) ?? []),
  ].filter(Boolean);

  return teamMembersEmails;
};

interface IInvitedAndExistingEmails {
  projectId: number;
  emails: string[];
  currentProject: any;
}

const invitedAndExistingEmails = async ({
  projectId,
  emails,
  currentProject,
}: IInvitedAndExistingEmails) => {
  const [invitesForCurrentProj, teamMemberEmails] = await Promise.all([
    prisma.invite.findMany({
      where: {
        projectId: projectId,
        expired: false,
      },
      select: {
        emails: true,
      },
    }),
    checkTeamMemberEmails(currentProject.teamId!),
  ]);
  console.log(
    "🚀 ~ file: createInviteLink.ts:42 ~ consthandler:NextApiHandler= ~ invitesForCurrentProj:",
    invitesForCurrentProj,
  );
  const alreadyInvitedEmails = invitesForCurrentProj.map(
    (invite) => invite.emails[0],
  );
  const emailsToInvite = emails.filter(
    (email: string) => !alreadyInvitedEmails.includes(email),
  );

  console.log("======>  Emails to invite: ", emailsToInvite);
  const emailExists = currentProject?.members.some((member: IMember) =>
    emails.includes(member?.user.email!),
  );
  console.log("---- Current Team has the following emails: ", teamMemberEmails);
  return {
    teamMemberEmails,
    emailExists,
    emailsToInvite,
  };
};
export default handler;
