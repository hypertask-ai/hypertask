"use client";

import { getJson } from "@/lib/httpClient";
import { useEffect, useState } from "react";
import SettingsCard from "./SettingsCard";
import SettingsSectionShell from "./SettingsSectionShell";
import { useSettingsTeam } from "./useSettingsTeam";

type PercentageRow = {
  label: string;
  pct: number;
};

type ModelUsageRow = {
  label: string;
  onYourKey: boolean;
  pct: number | null;
};

type AiUsageData = {
  configured: boolean;
  fundingSource: "customer" | "managed" | "shared" | null;
  period: { endDate: string; startDate: string } | null;
  allowance: {
    budgetUsd: number;
    pct: number;
    capped: boolean;
    remainingUsd: number;
    resetsOn: string;
    projectedPct: number | null;
    usedUsd: number;
  } | null;
  includedWithHypertask: { usedUsd: number } | null;
  models: ModelUsageRow[];
  features: PercentageRow[];
  boards: PercentageRow[];
  tasks: PercentageRow[];
  agents: PercentageRow[];
  members: PercentageRow[];
  usageMessage: string | null;
};

const FEATURE_LABELS: Record<string, string> = {
  chat: "AI chat",
  summary: "Summaries",
  editor: "Editor",
  "task-writer": "Task writer",
  "hyper-mentioned": "@HyperAI",
  "custom-instructions": "Custom instructions",
  "onboarding-board": "Onboarding",
  "task-questions": "Question suggestions",
};
const featureLabel = (slug: string) => FEATURE_LABELS[slug] ?? slug;

const formatResetDate = (iso: string) => {
  const parsed = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(parsed.getTime())
    ? iso
    : parsed.toLocaleDateString("en-US", {
        day: "numeric",
        month: "short",
        timeZone: "UTC",
      });
};

const ModelRow = ({ row }: { row: ModelUsageRow }) => (
  <div className="grid grid-cols-[minmax(0,1.5fr)_minmax(72px,2fr)_84px] items-center gap-3 rounded-[5px] px-2 py-2 hover:bg-hover-active">
    <span className="truncate text-dense font-semibold text-white-black">
      {row.label}
    </span>
    <div className="h-1.5 overflow-hidden rounded-full bg-active-modal-element">
      {row.pct !== null && !row.onYourKey ? (
        <div
          className="h-full rounded-full bg-hypertasks-purple"
          style={{ width: `${Math.min(row.pct, 100)}%` }}
        />
      ) : null}
    </div>
    <span className="whitespace-nowrap text-right text-dense font-medium text-text-light-gray">
      {row.onYourKey ? "on your key" : `${row.pct ?? 0}%`}
    </span>
  </div>
);

const PercentageUsageRow = ({ row }: { row: PercentageRow }) => (
  <div className="flex items-center justify-between gap-4 rounded-[5px] px-2 py-2 hover:bg-hover-active">
    <span className="min-w-0 flex-1 truncate text-dense font-semibold text-white-black">
      {row.label}
    </span>
    <span className="shrink-0 text-right text-dense font-medium text-text-light-gray">
      {row.pct}%
    </span>
  </div>
);

const EmptyState = ({ children }: { children: React.ReactNode }) => (
  <p className="px-2 py-2 text-dense font-medium text-text-light-gray">
    {children}
  </p>
);

type TeamTarget = { projectId?: number; teamId: string; teamName: string };

const AiUsageSection = () => {
  const { teamId, project, team } = useSettingsTeam();
  const [teams, setTeams] = useState<TeamTarget[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const projectId = project?.id;
  const teamName = team?.title;
  useEffect(() => {
    let cancelled = false;
    getJson<{ teams: TeamTarget[] }>("/api/settings/ai-usage/owned-teams")
      .then((response) => {
        if (cancelled) return;
        const targets: TeamTarget[] = Array.isArray(response.teams)
          ? response.teams.map((owned) => ({ ...owned }))
          : [];
        if (teamId && !targets.some((target) => target.teamId === teamId)) {
          targets.push({ projectId, teamId, teamName: teamName ?? "This team" });
        }
        setTeams(targets);
      })
      .catch((requestError) => {
        console.error(requestError);
        if (!cancelled) {
          setTeams([]);
          setError("AI usage is currently unavailable.");
        }
      });

    return () => {
      cancelled = true;
    };
  }, [projectId, teamId, teamName]);

  return (
    <SettingsSectionShell title="AI usage">
      {teams?.length ? (
        teams.map((target) => <TeamAiUsageCard key={target.teamId} target={target} />)
      ) : (
        <SettingsCard title="Teams">
          <EmptyState>
            {error ?? (teams ? "Open a team board before viewing AI usage." : "Loading AI usage")}
          </EmptyState>
        </SettingsCard>
      )}
    </SettingsSectionShell>
  );
};

const TeamAiUsageCard = ({ target }: { target: TeamTarget }) => {
  const [data, setData] = useState<AiUsageData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const projectId = target.projectId;
  const { teamId } = target;

  useEffect(() => {
    let cancelled = false;

    const params = new URLSearchParams({ teamId });
    if (projectId !== undefined) params.set("projectId", String(projectId));
    getJson<AiUsageData>(`/api/settings/ai-usage?${params}`)
      .then((response) => {
        if (!cancelled) setData(response);
      })
      .catch((requestError) => {
        console.error(requestError);
        if (!cancelled) setError("AI usage is currently unavailable.");
      });

    return () => {
      cancelled = true;
    };
  }, [projectId, teamId]);

  const members = data?.members ?? [];
  const allowance = data?.allowance ?? null;

  return (
    <SettingsCard title={target.teamName}>
      {!error && data && allowance ? null : (
        <EmptyState>
          {error ??
            data?.usageMessage ??
            (data
              ? "Monthly AI allowance is currently unavailable."
              : "Loading AI usage")}
        </EmptyState>
      )}

      {!error && data && allowance ? (
        <div className="flex flex-col gap-4">
          <div>
            <div className="flex items-end gap-2">
              <span className="text-display font-semibold leading-none text-white-black">
                {allowance.pct}%
              </span>
              <span className="pb-0.5 text-dense font-medium text-text-light-gray">
                used this month
              </span>
            </div>
            <div
              aria-label={`${allowance.pct}% of monthly AI allowance used`}
              aria-valuemax={100}
              aria-valuemin={0}
              aria-valuenow={Math.min(allowance.pct, 100)}
              className="mt-4 h-2 w-full overflow-hidden rounded-full bg-hover-active"
              role="progressbar"
            >
              <div
                className="h-full rounded-full bg-hypertasks-header-blue"
                style={{ width: `${Math.min(allowance.pct, 100)}%` }}
              />
            </div>
            <p className="mt-3 text-dense font-medium text-text-light-gray">
              Resets on {formatResetDate(allowance.resetsOn)}
              {allowance.projectedPct !== null
                ? ` · on track to use ~${allowance.projectedPct}% this month`
                : ""}
            </p>
          </div>

          {data.models.length > 0 ? (
            <UsageGroup title="By model">
              {data.models.map((row, index) => (
                <ModelRow key={`${row.label}-${index}`} row={row} />
              ))}
            </UsageGroup>
          ) : null}

          {data.features.length > 0 ? (
            <UsageGroup title="By feature">
              {data.features.map((row, index) => (
                <PercentageUsageRow
                  key={`${row.label}-${index}`}
                  row={{ ...row, label: featureLabel(row.label) }}
                />
              ))}
            </UsageGroup>
          ) : null}

          {data.boards.length > 0 ? (
            <UsageGroup title="Most active boards">
              {data.boards.map((row, index) => (
                <PercentageUsageRow key={`${row.label}-${index}`} row={row} />
              ))}
            </UsageGroup>
          ) : null}


          {members.length > 0 ? (
            <UsageGroup title="By member">
              {members.map((row, index) => (
                <PercentageUsageRow key={`${row.label}-${index}`} row={row} />
              ))}
            </UsageGroup>
          ) : null}
        </div>
      ) : null}
    </SettingsCard>
  );
};

const UsageGroup = ({
  children,
  title,
}: {
  children: React.ReactNode;
  title: string;
}) => (
  <div className="flex flex-col gap-1">
    <p className="px-2 pt-2 text-meta font-semibold uppercase tracking-wide text-text-light-gray">
      {title}
    </p>
    {children}
  </div>
);

export default AiUsageSection;