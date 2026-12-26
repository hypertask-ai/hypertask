import {
  TaskInfoLabel,
  TaskInfoRow,
  TaskInfoValue,
} from "@/components/PageComponents/TaskDetail/MainPageComponents";
import { ITaskPullRequest } from "@/models/model";
import { GitMerge, GitPullRequest } from "lucide-react";
import { derivePullRequestDisplayState } from "@/lib/pullRequests/githubPullRequests";
import { pullRequestBadgeByState } from "@/components/PageComponents/TaskDetail/pullRequestBadge";

export function PullRequestRows({ pullRequests }: { pullRequests: ITaskPullRequest[] }) {
  return (
    <>
      {pullRequests.length > 0 && (
        <TaskInfoRow alignTop>
          <TaskInfoLabel>Pull requests</TaskInfoLabel>
          <TaskInfoValue className="flex min-w-0 flex-col gap-1 overflow-hidden">
            {pullRequests.map((pullRequest) => {
              const displayState = derivePullRequestDisplayState(
                pullRequest.lifecycle,
                pullRequest.checkState
              );
              const badge = pullRequestBadgeByState[displayState];
              const PullRequestIcon =
                displayState === "merged" ? GitMerge : GitPullRequest;
              return (
                <a
                  key={pullRequest.id}
                  href={pullRequest.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex w-full max-w-full min-w-0 items-center gap-1.5 overflow-hidden py-0.5"
                  title={pullRequest.title}
                >
                  <PullRequestIcon
                    size={14}
                    strokeWidth={1.8}
                    className="shrink-0"
                    style={{ color: badge.color }}
                  />
                  <span className="min-w-0 flex-1 truncate text-white-black hover:underline">
                    #{pullRequest.number} {pullRequest.repositoryName}
                  </span>
                  <span
                    className="inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold leading-none"
                    style={{ color: badge.color }}
                  >
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: badge.color }}
                    />
                    {badge.label}
                  </span>
                </a>
              );
            })}
          </TaskInfoValue>
        </TaskInfoRow>
      )}
    </>
  );
}
