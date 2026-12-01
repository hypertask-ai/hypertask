"use client";

import { useEffect, useState } from "react";

export function useStableCanViewOthers(
  resolved: boolean | undefined,
  teamId: string,
  layoutStable: boolean
) {
  const [byTeam, setByTeam] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!layoutStable || resolved === undefined || !teamId) return;
    setByTeam((previous) =>
      previous[teamId] === resolved ? previous : { ...previous, [teamId]: resolved }
    );
  }, [layoutStable, resolved, teamId]);

  if (!layoutStable) return resolved ?? false;
  return resolved ?? byTeam[teamId] ?? false;
}
