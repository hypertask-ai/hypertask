import type { TeamId } from "@/lib/ids";

export const upsertTasksByTeamIdHandler = async (teamId: TeamId | undefined) => {
  console.log("Pinecone team task/comment indexing is retired; skipping.", teamId);
  return "Success";
};
