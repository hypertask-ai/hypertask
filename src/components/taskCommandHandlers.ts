import { CommandMode } from "@/models/enums";
import type { useCommandsState } from "./useCommandsState";

type TaskCommandContext = Pick<ReturnType<typeof useCommandsState>, "commentFunctionHandler" | "copyURLFunctionHandler">;

export const taskCommandHandlers: Partial<Record<CommandMode, (context: TaskCommandContext) => void>> = {
  [CommandMode.CopyCommentURL]: (context) => context.commentFunctionHandler("CopyCommentLinkURL"),
  [CommandMode.BranchInNewChat]: (context) => context.commentFunctionHandler("BranchInNewChat"),
  [CommandMode.CopyCommentToAiChat]: (context) => context.commentFunctionHandler("CopyCommentToAiChat"),
  [CommandMode.SummarizeComment]: (context) => context.commentFunctionHandler("SummarizeComment"),
  [CommandMode.FastLikeComment]: (context) => context.commentFunctionHandler("FastLikeComment"),
  [CommandMode.CreateTaskFromComment]: (context) => context.commentFunctionHandler("CreateTaskFromComment"),
  [CommandMode.StarComment]: (context) => context.commentFunctionHandler("StarComment", "Private"),
  [CommandMode.PinComment]: (context) => context.commentFunctionHandler("StarComment", "Public"),
  [CommandMode.BlockerComment]: (context) => context.commentFunctionHandler("BlockerComment"),
  [CommandMode.ReplyToComment]: (context) => context.commentFunctionHandler("ReplyToComment"),
  [CommandMode.ReactToComment]: (context) => context.commentFunctionHandler("ReactToComment"),
  [CommandMode.EditComment]: (context) => context.commentFunctionHandler("EditComment"),
  [CommandMode.CopyCommentContent]: (context) => context.commentFunctionHandler("CopyCommentContent"),
  [CommandMode.CopyUrlTask]: (context) => context.copyURLFunctionHandler("Private"),
  [CommandMode.CopyFormattedURLTask]: (context) => context.copyURLFunctionHandler("PrivateFormatted"),
  [CommandMode.CopyPublicUrlTask]: (context) => context.copyURLFunctionHandler("Public"),
  [CommandMode.CopyPublicFormattedUrlTask]: (context) => context.copyURLFunctionHandler("PublicFormatted"),
  [CommandMode.CopyTaskID]: (context) => context.copyURLFunctionHandler("ID"),
  [CommandMode.CopyTaskTitleAndID]: (context) => context.copyURLFunctionHandler("TitleAndID"),
};
