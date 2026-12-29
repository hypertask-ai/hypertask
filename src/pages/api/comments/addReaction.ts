import { withAgentScopeRequest } from "@/lib/auth/agentScope";
import prisma from "@/lib/prisma";
import type { UserId } from "@/lib/ids";
import { IComment } from "@/models/model";
import { sendDataNewCommentFCM } from "@/utils/controllers/FCM";
import checkReminderAndCreateNotification from "@/utils/controllers/notifications/creation-service/check-reminder_create-notification";
import { broadcastTaskComment } from "@/lib/realtime/server";
import { omitCommentSeen } from "@/utils/controllers/comments/readReceipts";
import { persistCommentReactionWebhook, prepareCommentReactionWebhook } from "@/lib/agentWebhooks/commentReaction";
import { publishAgentWebhookDeliveries } from "@/lib/agentWebhooks/outbox";
import { NextApiHandler, NextApiRequest, NextApiResponse } from "next";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { userCanAccessTaskContent } from "@/utils/controllers/tasks/assertTaskAccess";
import { lockCommentReactions } from "@/lib/mcp/comments/reactionLock";
import { taskWriteAccessWhere } from "@/utils/controllers/projects/getAllIncludes";

const isId = (value: any) => Number.isInteger(value) && value > 0;
const isText = (value: any) => typeof value === "string" && value.trim().length > 0;

const handler: NextApiHandler = async (req: NextApiRequest, res: NextApiResponse) => {
    if (req.method === "POST") {

        try {
            const session = await getSessionUser(new Headers(req.headers as Record<string, string>));
            if (!session) return res.status(401).json({ message: "Unauthorized" });
            const { userId: bodyUserId, taskId, commentId, emoji, unified, names,alreadyReacted } = req.body;
            if (bodyUserId != null && Number(bodyUserId) !== session.userId) {
                return res.status(403).json({ message: "Forbidden" });
            }
            const userId = session.userId;
            if (!isId(taskId) || !isId(commentId) || !isText(unified) || !isText(emoji)) {
                return res.status(400).json({
                    message: "taskId and commentId must be ids, and unified and emoji must be non-empty.",
                });
            }
            const reactionNames = Array.isArray(names) ? names : [];
            const webhookInput = { commentId, reactorUserId: userId as UserId, reactorIsAgent: false, emoji, added: true };
            const [canAccess, commentExists, preparedWebhook] = await Promise.all([
                userCanAccessTaskContent(userId, taskId),
                prisma.comment.findFirst({
                    where: {
                        id: commentId,
                        taskId: taskId,
                        task: { project: taskWriteAccessWhere(userId, session.agentId, session.teamScope) },
                    },
                    select: { id: true },
                }),
                prepareCommentReactionWebhook(webhookInput),
            ]);
            if (!canAccess) {
                return res.status(403).json({ message: "Forbidden" });
            }
            if (!commentExists) {
                return res.status(404).json({ message: "Comment not found" });
            }
            const result = await prisma.$transaction(async (tx) => {
                await lockCommentReactions(tx, commentId);
                const where = { unified, commentId, userId, agentId: null };
                const existing = await tx.reaction.findMany({ where });
                if (existing.length) {
                    const deleted = await tx.reaction.deleteMany({ where });
                    return { reaction: null, deleted, deliveryIds: [] as string[] };
                }
                const reaction = await tx.reaction.create({
                    data: { unified, commentId, userId, taskId, names: reactionNames, emoji },
                    include: { user: true, comment: { include: { creator: true } }, task: true },
                    relationLoadStrategy: "join",
                });
                const deliveryIds = preparedWebhook
                    ? await persistCommentReactionWebhook(tx, preparedWebhook, webhookInput)
                    : [];
                return { reaction, deleted: null, deliveryIds };
            });
            if (result.reaction) {
                const reaction = result.reaction;
                const afterAppDomain = `detail/project-${reaction.task.projectId}/${reaction.task.uniqueIndex}`;
                await Promise.all([
                    reaction.userId !== reaction.comment?.creatorId
                        ? notifySafely(reaction, afterAppDomain, userId)
                        : Promise.resolve(),
                    publishAgentWebhookDeliveries(result.deliveryIds).catch((error) => {
                        console.error("[comment-reaction] agent webhook publish failed", error);
                    }),
                ]);
                void broadcastTaskComment(taskId, { originUserId: userId });
                return res.status(200).json({ ...reaction,
                    comment: reaction.comment ? omitCommentSeen(reaction.comment) : reaction.comment });
            }
            void broadcastTaskComment(taskId, { originUserId: userId });
            return res.status(alreadyReacted !== undefined ? 200 : 202).json(alreadyReacted !== undefined ? undefined : result.deleted);
        } catch (error) {
            console.error("POST /api/comments/addReaction failed", error);
            res.status(500).json({ message: "Internal server error" });
        }
    } else {
        res.status(405).json({ message: "Method not allowed" });
    }
};

const notifySafely = async(reaction:any,afterAppDomain:string,userId:number)=>{
    try {
        await sendNotification(reaction, afterAppDomain, userId)
    } catch (error) {
        console.error("addReaction: reaction notification failed", error)
    }
}

const sendNotification = async(reaction:any,afterAppDomain:string,userId:number)=>{
    const recipientUserId = reaction.comment?.creatorId
    if (typeof recipientUserId !== "number") return

    const devices = await prisma.subscribedDevices.findMany({
        relationLoadStrategy: "join",
        where:{
            user:{
                id:recipientUserId
            }
        },
        include:{
            user:true
        }
    })
       const body = {
        type:"newComment",
        notificationTitle:`${reaction.user.displayName} reacted ${reaction.emoji} on your comment`,
        notificationBody:`${(reaction.comment.text ?? "").replace(/<[^>]+>/g, '')}`,
        devices,
        payload:"",
        taskId:reaction.taskId,
        taskTitle:reaction.comment.taskTitle,
        afterAppDomain}

        const notificationBody = {
            commentId:reaction.commentId,
            taskId:reaction.taskId,
            reactionId:reaction.id,
            userId:recipientUserId,
            type:"Reacted",
            projectId:reaction.task.projectId,
            fromUserId:userId
        }

        const notification = await checkReminderAndCreateNotification(
            recipientUserId,
            reaction.task.projectId,
            reaction.taskId,
            notificationBody,
        )
        if (notification) {
            sendDataNewCommentFCM(body)
        }
}

export default ((req, res) => withAgentScopeRequest(req, () => handler(req, res))) satisfies NextApiHandler;
