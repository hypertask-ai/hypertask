
import prisma from "@/lib/prisma";
import { isPlanLimitReachedError, planLimitResponse } from "@/lib/planLimits";
import { isDeletedBoardError, updateProjectStatus } from "./boardQuota";
import getFirst from "./getFirst";
import isProjectAdmin from "./isProjectAdmin";



const archiveProject = async(projectId:number, userId:number) =>{
    try {

      if (!userId || !projectId) 
        return ({
          status:400,
          json:{message:"Missing Required Data"}
        })

      const [project, isAdmin] = await Promise.all([
        prisma.project.findUnique({ where: { id: projectId }, select: { id: true, status: true } }),
        isProjectAdmin(userId, projectId),
      ]);

      if (!project || !isAdmin){
        return ({
            status:401,
            json:{message:"Only Board owner or admin can archive this board."}
          })
      }


      if (project.status === "Deleted") {
        return { status: 400, json: { message: "Deleted boards cannot be archived or restored." } };
      }

    if (project.status==="Normal"){
      await updateProjectStatus(project.id, "Archive", {
        actorUserId: userId,
        entryPoint: "projects.archiveProject.archive",
      }, { archiveNotifications: true, omitSelect: true });
      await prisma.favorites.deleteMany({
        where:{
          projectId: project.id,
        }
      })
      const firstProject = await getFirst(userId, { withTasks: true })
      return ({
        status:200,
        json:{message:"Success", firstProject: firstProject.json}
      })

    }
    else{
      await updateProjectStatus(project.id, "Normal", {
        actorUserId: userId,
        entryPoint: "projects.archiveProject.restore",
      }, { archiveNotifications: true });
    }

      return ({
        status:200,
        json:{message:"Success"}
      })

    } catch (error) {
      if (isDeletedBoardError(error)) {
        return { status: 400, json: { message: error.message } };
      }
      if (isPlanLimitReachedError(error)) {
        const refusal = planLimitResponse(error);
        return { status: refusal.status, json: refusal.body };
      }
      console.error(error);
      return ({
        status:500,
        json:{ error: 'Failed to add new section' }
      })
    }

}

export default archiveProject
