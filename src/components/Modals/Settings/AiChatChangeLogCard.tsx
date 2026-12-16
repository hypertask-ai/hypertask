"use client";

import { useQuery } from "@tanstack/react-query";
import { getAiChatChangeLog } from "@/lib/api/typedClient";
import SettingsCard from "./SettingsCard";

const formatWhen = (value: string) => new Date(value).toLocaleString();

type AiChatChangeLogCardProps = {
  teamId: string;
};

const AiChatChangeLogCard = ({ teamId }: AiChatChangeLogCardProps) => {
  const query = useQuery({
    queryKey: ["aiChatChangeLog", teamId],
    queryFn: async () => (await getAiChatChangeLog({ teamId })).data,
  });
  const entries = query.data?.entries ?? [];

  return (
    <SettingsCard title="AI chat change log">
      {query.isLoading ? (
        <p className="px-2 text-dense font-medium text-text-light-gray">
          Loading AI chat change log
        </p>
      ) : query.isError ? (
        <p className="px-2 text-dense font-medium text-text-light-gray">
          Could not load the AI chat change log.
        </p>
      ) : entries.length === 0 ? (
        <p className="px-2 text-dense font-medium text-text-light-gray">
          No AI chat changes recorded yet.
        </p>
      ) : (
        <ul className="flex flex-col">
          {entries.map((entry) => (
            <li
              key={entry.id}
              className="flex flex-col gap-1 border-b border-border-light-gray-thin px-2 py-2 last:border-b-0"
            >
              <div className="flex items-start justify-between gap-3">
                <p className="min-w-0 font-semibold text-white-black">
                  {entry.what}
                </p>
                <time className="shrink-0 text-micro font-medium text-text-light-gray">
                  {formatWhen(entry.when)}
                </time>
              </div>
              <p className="text-dense font-medium text-text-light-gray">
                {`${entry.whoName} · ${entry.action} · ${String(entry.from)} -> ${String(entry.to)}`}
              </p>
            </li>
          ))}
        </ul>
      )}
    </SettingsCard>
  );
};

export default AiChatChangeLogCard;
