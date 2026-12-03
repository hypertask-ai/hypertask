
import prisma from "@/lib/prisma";
import { isPlanLimitReachedError, planLimitResponse } from "@/lib/planLimits";
import { updateProjectStatus } from "./boardQuota";
import getFirst from "./getFirst";
import isProjectAdmin from "./isProjectAdmin";



const archiveProject = async(projectId:number, userId:number) =>{
    try {

      if (!userId || !projectId) 
        return ({
          status:400,
          json:{message:"Missing Required Data"}
        })

      const project = await prisma.project.findUnique({
        where:{
            id:projectId
        }
      })
        
      if (!project || !(await isProjectAdmin(userId, projectId))){
        return ({
            status:401,
            json:{message:"Only Board owner or admin can archive this board."}
          })
      }


    if (project.status === "Normal") {
    console.log ("--------------------------- Arhciving all the notifications ---------------------")
    await prisma.notification.updateMany({
        where:{
            projectId:projectId
        },
        data:{
            status:"Archive"
        }
    })
    console.log ("================= notifications Archived. =================")
    }


    console.log ("--------------------------- Arhciving THE ACTUAL PROJECT ---------------------")

    if (project.status==="Normal"){
      await prisma.task.updateMany({
        where: { projectId: project.id, status: "Normal" },
        data: { status: "Archive" },
      });
      const updated_project = await prisma.project.update({
          where:{
              id:project.id
          },
          data:{
              status:"Archive"
          }
      })
      await prisma.favorites.deleteMany({
        where:{
          projectId: project.id,
        }
      })
      const firstProject = await getFirst(userId, { withTasks: true })
      console.log("🚀 ~ file: archiveProject.ts:55 ~ archiveProject ~ updated_project:", updated_project)
      return ({
        status:200,
        json:{message:"Success", firstProject: firstProject.json}
      })
      
    }
    else{
      const updated_project = await updateProjectStatus(project.id, "Normal", {
        actorUserId: userId,
        entryPoint: "projects.archiveProject.restore",
      });
      await prisma.notification.updateMany({ where: { projectId }, data: { status: "Archive" } });
    console.log("🚀 ~ file: archiveProject.ts:55 ~ archiveProject ~ updated_project:", updated_project)
  
    }

    
      return ({
        status:200,
        json:{message:"Success"}
      })

    } catch (error) {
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
