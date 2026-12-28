import type { TaskId } from "@/lib/ids";
import { useGetAllFollowers } from "@/hooks/Task Detail/useGetFollowers";
import { ITask } from "@/models/model";
import { currentUserAtom } from "@/store";
import { useQueryClient } from "@tanstack/react-query";
import { postJson, postJsonWithResponse } from "@/lib/httpClient";
import { useRecoilState } from "@/lib/state";
import { refreshTaskDetailReadAfterWrite } from "@/lib/taskDetailReads";
import toast from "react-hot-toast";
import { followNote } from "@/lib/followers/followNote";

const useFollowers = (task: ITask) => {
  const [currentUser, _setCurrentUser] = useRecoilState(currentUserAtom);
  const { data: followers } = useGetAllFollowers(
    ["followersFor:", task.id],
    task.id,
  );
  const queryClient = useQueryClient();
  const path = `${process.env.NEXT_PUBLIC_BASEURL}/detail/project-${task.projectId}/${task.uniqueIndex}`;

  const PostFollower = async (userId: number, taskId: number) => {
    const check = followers?.some(
      (item: any) => item?.userId === userId && item.taskId === taskId,
    );

    const isSelf = userId === currentUser?.id;

    try {
      const response = await postJsonWithResponse("/api/follower/createFollower", {
        userId,
        taskId,
        mentionById: currentUser.id,
      });

      if (response.status === 200) {
        if (currentUser?.id) refreshTaskDetailReadAfterWrite(queryClient, currentUser.id, taskId as TaskId);
        queryClient.refetchQueries({
          queryKey: ["followersFor:", task.id],
        });
        sendEmailToFollower({
          receiver: userId,
          sender: currentUser.displayName,
          taskTitle: task.title,
          taskLink: path,
          taskId: task.id,
        });
        toast("Added as follower");
      } else if (isSelf) toast(followNote(response.data));
    } catch (error: any) {
      if (isSelf) toast(followNote(error?.response?.data));
      else toast("Could not add them as a follower");
    }
  };

  const PostMention = (userId: number, taskId: number, commentId?: number) => {
    try {
      postJson("/api/comments/createMention", {
        userId,
        taskId,
        mentionedBy: currentUser.id,
        taskTitle: task?.title,
        taskLink: path + `?commentId=${commentId}`,
        commentId,
        projectId: task.projectId,
      });

      sendEmailToFollower({
        receiver: userId,
        sender: currentUser?.displayName,
        taskTitle: task?.title,
        taskLink: path,
        mentionType: "mention",
        taskId: task?.id,
      });
    } catch (error) {
      console.log("error creating mention notification", error);
    }
  };

  async function handleAgentMention(agentId: string, taskId: number) {
    try {
      const response = await postJsonWithResponse("/api/follower/createFollower", {
        agentId,
        taskId,
        mentionById: currentUser.id,
      });
      if (response.status === 200 && currentUser?.id) refreshTaskDetailReadAfterWrite(queryClient, currentUser.id, taskId as TaskId);
    } catch (error) {
      console.log("🚀 ~ handleAgentMention ~ error:", error);
    }
  }

  function sendEmailToFollower(body: {
    receiver: number;
    sender: string;
    taskTitle: string;
    taskLink: string;
    mentionType?: "mention";
    taskId?: number;
  }) {
    try {
      postJson("/api/notifications/sendEmailToFollower", { ...body });
    } catch (error) {
      console.log("🚀 ~ sendEmailToFollower ~ error:", error);
    }
  }

  return {
    PostFollower,
    PostMention,
    handleAgentMention,
  };
};

export default useFollowers;
