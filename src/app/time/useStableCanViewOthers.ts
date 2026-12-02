"use client";

import { useEffect, useState } from "react";

type Retained = { teamId: string; byTeam: Record<string, boolean> };

function retainedAnswer(memory: Retained, resolved: boolean | undefined, teamId: string) {
  const switched = memory.teamId !== "" && teamId !== "" && memory.teamId !== teamId;
  return resolved ?? memory.byTeam[teamId] ?? (switched ? undefined : memory.byTeam[memory.teamId]);
}

export function useStableCanViewOthers(
  resolved: boolean | undefined,
  teamId: string,
  layoutStable: boolean,
  initialCanViewOthers = false
) {
  const [memory, setMemory] = useState<Retained>({ teamId, byTeam: { [teamId]: initialCanViewOthers } });

  useEffect(() => {
    if (!layoutStable) return;
    setMemory((previous) => {
      const answer = retainedAnswer(previous, resolved, teamId);
      const owner = teamId || previous.teamId;
      if (previous.teamId === owner && previous.byTeam[teamId] === answer) return previous;
      return {
        teamId: owner,
        byTeam: answer === undefined ? previous.byTeam : { ...previous.byTeam, [teamId]: answer },
      };
    });
  }, [layoutStable, resolved, teamId]);

  if (!layoutStable) return resolved ?? false;
  return retainedAnswer(memory, resolved, teamId) ?? false;
}
