import { NextResponse } from "next/server";
import { z } from "zod";
import { taskWriteRoute, type TaskWriteRoute } from "./route";
import type { UserId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import { sendDataNewCommentFCM } from "@/utils/controllers/FCM";
import checkReminderAndCreateNotification from "@/utils/controllers/notifications/creation-service/check-reminder_create-notification";
import { getReactionsByDescriptionId } from "@/utils/controllers/tasks/getTask";
import { userCanAccessTaskContent } from "@/utils/controllers/tasks/assertTaskAccess";

const createdReactionSelect = {
  id: true,
  userId: true,
  taskId: true,
  emoji: true,
  user: { select: { displayName: true } },
  description: { select: { creatorId: true, content: true } },
  task: { select: { projectId: true, uniqueIndex: true, userId: true, title: true } },
} as const;

const route = taskWriteRoute({
  schema: z.custom<Record<string, any>>(() => true),
  validationMessage: "Invalid request",
  allowNullBody: true,
  operation: async (body, session) => {
    const req = { body };
    const { userId: bodyUserId, taskId,descriptionId, emoji, unified, names,alreadyReacted } = req.body;
    if (bodyUserId != null && Number(bodyUserId) !== session.userId) {
        return NextResponse.json({ message: "Forbidden" }, { status: 403 });
    }
    const userId = session.userId;
    const parsedTaskId = Number(taskId);
    if (!Number.isInteger(parsedTaskId) || parsedTaskId <= 0 || !descriptionId || !unified || !emoji) {
        return NextResponse.json({ message: "Missing required information" }, { status: 400 });
    }
    if (!(await userCanAccessTaskContent(userId, parsedTaskId))) {
        return NextResponse.json({ message: "Forbidden" }, { status: 403 });
    }
    const [description, findReaction] = await Promise.all([
        prisma.description.findFirst({
            where: { id: String(descriptionId), taskId: parsedTaskId },
            select: { id: true },
        }),
        prisma.reaction.findMany({
            where: { unified, descriptionId, userId },
            select: { id: true },
        }),
    ]);
    if (!description) return NextResponse.json({ message: "Description not found" }, { status: 404 });
    console.log("🚀 ~ consthandler:NextApiHandler= ~ findReaction:", findReaction)
    if (findReaction.length===0 ){
        const reaction = await prisma.reaction.create({
            relationLoadStrategy: "join",
            data:{
                unified:unified,
                descriptionId:descriptionId,
                userId:userId,
                taskId:parsedTaskId,
                names:names,
                emoji:emoji
            },
            select: createdReactionSelect
        })
        const afterAppDomain=`detail/project-${reaction.task.projectId}/${reaction.task.uniqueIndex}`

        if (reaction.userId!==reaction.description?.creatorId){
            const [reactionsToReturn] = await Promise.all([
                getReactionsByDescriptionId(descriptionId),
                sendNotification(reaction, afterAppDomain, userId as UserId),
            ]);
            return NextResponse.json(reactionsToReturn, { status: 200 });
        }
        const reactionsToReturn = await getReactionsByDescriptionId(descriptionId)
        return NextResponse.json(reactionsToReturn, { status: 200 });
    }

    else if (alreadyReacted!==undefined){
        var reaction;
        const deleted= await prisma.reaction.deleteMany({
            where:{
                unified:unified,
                descriptionId:descriptionId,
                userId:userId,
            }
        })

        if (!alreadyReacted && findReaction.length==0){
            reaction = await prisma.reaction.create({
               relationLoadStrategy: "join",
               data:{
                   unified:unified,
                   descriptionId:descriptionId,
                   userId:userId,
                   taskId:parsedTaskId,
                   names:names,
                   emoji:emoji
               },
               select: createdReactionSelect
           })
           const afterAppDomain=`detail/project-${reaction.task.projectId}/${reaction.task.uniqueIndex}`
           if (reaction.userId!==reaction.description?.creatorId){
               const [reactionsToReturn] = await Promise.all([
                   getReactionsByDescriptionId(descriptionId),
                   sendNotification(reaction, afterAppDomain, userId as UserId),
               ]);
               return NextResponse.json(reactionsToReturn, { status: 200 });
           }

        }
        const reactionsToReturn = await getReactionsByDescriptionId(descriptionId)
        return NextResponse.json(reactionsToReturn, { status: 200 });
    }
    else if (findReaction.length>0){
        const deleted= await prisma.reaction.deleteMany({
            where:{
                unified:unified,
                descriptionId:descriptionId,
                userId:userId,
            },
        })
        const reactionsToReturn = await getReactionsByDescriptionId(descriptionId)
        return NextResponse.json(reactionsToReturn, { status: 200 });
    }
    return undefined;
  },
});

export const POST: TaskWriteRoute = async (request, session) => {
  try {
    return await route(request, session);
  } catch (error) {
    console.log(error);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
};

const sendNotification = async(reaction:any,afterAppDomain:string,userId:UserId)=>{
    const devicesPromise = prisma.subscribedDevices.findMany({
        relationLoadStrategy: "join",
        where:{
            user:{
                id:reaction.description.creatorId
            }
        },
        include:{
            user:true
        }
    })
        const notificationPromise = checkReminderAndCreateNotification(
            userId,
            reaction.task.projectId,
            reaction.taskId,
            {
                taskId:reaction.taskId,
                reactionId:reaction.id,
                userId:reaction.task.userId,
                type:"Reacted",
                projectId:reaction.task.projectId,
                fromUserId:userId
            }
          );
        const [devices, notification] = await Promise.all([devicesPromise, notificationPromise]);

        if(notification) {
            let notificationBody = reaction.description.content;
            let previousBody;
            do {
                previousBody = notificationBody;
                notificationBody = notificationBody.replace(/<[^>]+>/g, '');
            } while (notificationBody !== previousBody);
            notificationBody = notificationBody.replace(/[<>]/g, '');
            const body = {
                type:"newComment",
                notificationTitle:`${reaction.user.displayName} reacted ${reaction.emoji} on description`,
                notificationBody,
                devices,
                payload:"",
                taskId:reaction.taskId,
                taskTitle:reaction.task.title,
                afterAppDomain
            }
            sendDataNewCommentFCM(body)
        }
}
