"use client";
import type { AgentId, CommentId, TaskId, UserId } from "@/lib/ids";
import { useContext, createContext } from "react";
import { useTaskContext } from "./TaskProvider";
import { useGetAllFollowers } from "@/hooks/Task Detail/useGetFollowers";
import useFollowers from "@/hooks/MultiPages/Tasks/useFollowersPost";

interface FollowersContextProps {
  prefix: string;
  followers: any[];
  PostFollower: (userId: UserId | number, taskId: TaskId | number) => Promise<void>;
  PostMention: (userId: UserId | number, taskId: TaskId | number, commentId?: CommentId | number) => void;
  handleAgentMention: (agentId: AgentId | string, taskId: TaskId | number) => Promise<void>;
}

export const FollowersProvider: React.FC<any> = ({ children }) => {
  const { currentTask } = useTaskContext();
  const { data: followers } = useGetAllFollowers(
    ["followersFor:", currentTask?.id],
    currentTask?.id!,
  );

  const { PostFollower, PostMention, handleAgentMention } = useFollowers(
    currentTask!,
  );

  const exportThis = {
    prefix: "followersFor:",
    followers,
    PostFollower,
    PostMention,
    handleAgentMention,
  };

  return (
    <FollowersContext.Provider value={exportThis}>
      {children}
    </FollowersContext.Provider>
  );
};
const FollowersContext = createContext<FollowersContextProps | undefined>(
  undefined,
);

export const useFollowersContext = () => {
  const context = useContext(FollowersContext);
  if (!context) {
    throw new Error(
      "usefollowerscontext must be used within a FollowersProvider",
    );
  }
  return context;
};
