import prisma from "@/lib/prisma";

type ProjectAdminClient = Pick<typeof prisma, "project">;

const isProjectAdmin = async (
  userId: number,
  projectId: number,
  db: ProjectAdminClient = prisma,
): Promise<boolean> => {
  const project = await db.project.findFirst({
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
  });

  return Boolean(project);
};

export default isProjectAdmin;
