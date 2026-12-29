import { enqueueOutsideSaveAndProcessSoon } from "@/lib/telemetry/analyticsIntents";
import { enqueueInviteSent, type Invitation } from "@/lib/telemetry/inviteAnalytics";

import { NextResponse } from "next/server";
import { z } from "zod";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import type { TaskWriteRoute } from "@/lib/api/task-writes/route";
import prisma from "@/lib/prisma";
import { createNotification, generateInviteLink, setViewSlug } from "@/pages/api/invite/createInviteLink";
import { cancelInvite } from "@/pages/api/invite/cancelInvite";
import { getProjectViewInclude } from '@/utils/controllers/projects/getAll';
import { getViewFromProject } from '@/utils/helperFunctions/Views/ViewsHelperFunctions';
import { sendEmailNotification } from '@/utils/controllers/notifications/sendNotification';
import { getSessionUser } from "@/lib/auth/getSessionUser";
import getMemberAndOwner from "@/utils/controllers/getMemberAndOwnerForBoard";
import { unverifiedEmailAccount } from "@/lib/auth/unverifiedEmailAccount";
import type { UserId } from "@/lib/ids";

export const runtime = "nodejs";

const bodySchema = z.object({
  projectId: z.coerce.number().int(),
  email: z.string().min(1),
});

const handler: TaskWriteRoute = async (req, authenticated) => {
  try {
    const session = authenticated ?? (await getSessionUser(req.headers));
    if (!session) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }
    const user = await prisma.user.findUnique({
      where: { id: session.userId },
      select: { id: true, displayName: true, email: true, userPicture: { select: { nameSet: true, displayName: true } } },
      relationLoadStrategy: "join",
    });
    if (!user) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const body = bodySchema.safeParse(await req.json());
    if (!body.success) return NextResponse.json({message:"Missing required information"}, { status: 400 })
    const { projectId, email } = body.data;
    const [allowed, emailStatus] = await Promise.all([
      getMemberAndOwner(projectId),
      unverifiedEmailAccount(user.id as UserId),
    ])
    if (!Array.isArray(allowed) || !allowed.includes(user.id)) return NextResponse.json({message:"Forbidden"}, { status: 403 })
    if (emailStatus !== "allowed") return NextResponse.json({ message: "Please confirm your email before inviting people." }, { status: 403 });
    const userId = user.id

      const invite = await prisma.invite.findFirst({
        where:{
          emails:{
            has:email
          },
          projectId
        },
        relationLoadStrategy: "join",
        include:{
          project:{
            include:{
              project_view:getProjectViewInclude({currentUserId: userId}),
            }
          
        }}
      })
      if (!invite) return NextResponse.json({message:"Invite not found"}, { status: 404 })

      const viewSlug = setViewSlug(getViewFromProject(invite.project))
      const inviteLink = await generateInviteLink(invite.id, projectId, invite.project.title ?? "", viewSlug, user.id)

      await cancelInvite(invite.id, email, projectId)
      await createNotification(email, inviteLink, user.id, invite.id, projectId)
      const sent = await sendEmailNotification("Invite", {
        sender: user.displayName ?? "",
        senderUserId: user.id,
        senderEmail: user.email,
        senderName: user.userPicture?.nameSet
          ? user.userPicture.displayName ?? undefined
          : undefined,
        recipient: email,
        title: invite.project.title ?? "",
        link: inviteLink,
      })
      if (sent) await enqueueOutsideSaveAndProcessSoon(() => enqueueInviteSent(prisma, invite as typeof invite & Invitation, "email", invite.userId));
      return NextResponse.json({message:"Success!"}, { status: 200 })
  } catch (error) {
      console.error("[invite/reSendInvite] request failed")
      return NextResponse.json(error, { status: 500 })
  }
};

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  "*": async () => handler,
}, { authorizationEndpoint: "shared-session" });
