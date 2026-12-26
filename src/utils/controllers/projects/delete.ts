import { stripe } from '@/lib/subscription';

import { guardedWrite } from "@/lib/db/guardedWrite";
import {
  HTPR_10874_ATOMIC_BOARD_DELETE_FLAG,
  HTPR_10897_BOARD_DELETE_404_FLAG,
  isFeatureEnabled,
} from "@/lib/flags";
import prisma from "@/lib/prisma";
import getFirst from "./getFirst";
import isProjectAdmin from "./isProjectAdmin";

const BOARD_DELETE_TIMEOUT_MS = 30_000;
const BOARD_NOT_FOUND = "Board not found";

class BoardDeleteRefusal extends Error {
  constructor(
    public readonly status: number,
    public readonly responseMessage: string,
  ) {
    super(responseMessage);
  }
}

async function deleteBoardAtomically(projectId: number, userId: number, returnNotFound: boolean) {
  if (!projectId || !userId) {
    return { status: 400, json: { message: "Missing Required Data" } };
  }
  try {
    await guardedWrite(
      prisma,
      async (tx) => {
        const project = await tx.project.findFirst({
          where: { id: projectId, status: { not: "Deleted" } },
          select: { teamId: true },
        });
        if (!project && returnNotFound) {
          throw new BoardDeleteRefusal(404, BOARD_NOT_FOUND);
        }
        if (!project?.teamId) {
          throw new BoardDeleteRefusal(400, "Missing Required Data");
        }
        const adminProject = await tx.project.findFirst({
          where: {
            id: projectId,
            OR: [
              { ownerId: userId },
              {
                members: {
                  some: {
                    userId,
                    status: "Accepted",
                    agentId: null,
                    role: "Admin",
                  },
                },
              },
            ],
          },
          select: { id: true },
        });
        if (!adminProject) {
          throw new BoardDeleteRefusal(403, "Only Board owner or admin can delete this board.");
        }
      },
      async (tx) => {
        await tx.project.update({ where: { id: projectId }, data: { status: "Deleted" } });
        await tx.favorites.deleteMany({ where: { projectId } });
        await tx.task.updateMany({ where: { projectId }, data: { status: "Deleted" } });
        await tx.notification.updateMany({ where: { projectId }, data: { status: "Deleted" } });
        await tx.member.deleteMany({ where: { projectId } });
      },
      { timeout: BOARD_DELETE_TIMEOUT_MS },
    );
  } catch (error) {
    if (error instanceof BoardDeleteRefusal) {
      return { status: error.status, json: { message: error.responseMessage } };
    }
    throw error;
  }

  const firstProject = await getFirst(userId, { withTasks: true });
  return { status: 200, json: { message: "Success", firstProject: firstProject.json } };
}

const deleteProject = async(currProjectID:number, userId:number) =>{
    try {
        const returnNotFound = await isFeatureEnabled(HTPR_10897_BOARD_DELETE_404_FLAG, userId);
        if (await isFeatureEnabled(HTPR_10874_ATOMIC_BOARD_DELETE_FLAG, userId)) {
          return await deleteBoardAtomically(currProjectID, userId, returnNotFound);
        }
        if (returnNotFound && (!currProjectID || !userId)) {
          return { status: 400, json: { message: "Missing Required Data" } };
        }
        const project = await prisma.project.findFirst({
            where:{
                id:currProjectID,
                status: returnNotFound ? { not: "Deleted" } : "Normal"
            }
         })
      if (returnNotFound && !project) {
        return { status: 404, json: { message: BOARD_NOT_FOUND } };
      }
      if (!currProjectID || !userId || !project?.teamId || project.status !== "Normal")
        return ({
          status:400,
          json:{message:"Missing Required Data"}
        })
      if (!(await isProjectAdmin(userId, currProjectID)))
        return ({
          status:401,
          json:{message:"Only Board owner or admin can delete this board."}
        })
      console.log("============================= DELETING PROJECT ==================")
      const updatedProject = await prisma.project.update({
        where: { id: currProjectID },
        data: {
          status:"Deleted"
        },
      });
      
      await prisma.favorites.deleteMany({
        where:{
          projectId: currProjectID,
        }
      })
      console.log("🚀 ~ file: delete.ts:28 ~ addSection ~ updatedProject:", updatedProject)

    console.log("============================= DELETING ALL TASKS ==================")
      const deleted_tasks = await prisma.task.updateMany({
        where:{
            projectId:currProjectID
        },
        data:{
            status:"Deleted"
        }
      })
      console.log("🚀 ~ file: delete.ts:32 ~ addSection ~ deleted_tasks:", deleted_tasks)


    console.log("============================= DELETING ALL NOTIFICATIONS ==================")
      const deleted_notis = await prisma.notification.updateMany({
        where:{
            projectId:currProjectID
        },
        data:{
            status:"Deleted"
        }
     })
     console.log("🚀 ~ file: delete.ts:43 ~ addSection ~ deleted_notis:", deleted_notis)
     
    console.log("============================= FIND ALL MEMBERS OF THAT PROJECT ==================")

    const allMembers = await prisma.member.findMany({
        where:{
            projectId:project.id
        }
    })
    console.log("count of all members : ", allMembers.length)
    console.log("============================= DELETING ALL MEMBERS ==================")

    for (const member of allMembers){

        console.log(" ----------  member: ", member.id)
        const deleted_members = await prisma.member.deleteMany({
           where:{
                id:member.id,
               projectId:currProjectID
           },
        })
        console.log("🚀 ~ file: delete.ts:84 ~ addSection ~ deleted_members:", deleted_members)
   
        const projectsWhereStillMember = await prisma.member.findMany({
           where:{
   
               project:{
                   teamId:project.teamId
               }
           }
         })  
         console.log("teams that user is still a part of: ", projectsWhereStillMember)
    }


      const firstProject = await getFirst(userId, { withTasks: true })

      return ({
        status:200,
        json:{message:"Success", firstProject: firstProject.json}
      })
    } catch (error) {
      console.error(error);
      return ({
        status:500,
        json:{ error: 'Failed to delete board' }
      })
    }

}

export default deleteProject
