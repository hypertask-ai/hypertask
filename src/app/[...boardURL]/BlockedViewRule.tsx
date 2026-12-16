"use client";

import { blockedViewRule } from "@/lib/constants/builtinViews";

export default function BlockedViewRule({ activeViewId, appShellRailOn = false }: { activeViewId?: string; appShellRailOn?: boolean }) {
  const rule = blockedViewRule(activeViewId);
  if (!rule) return null;
  return (
    <div className={appShellRailOn ? "md:ml-[var(--app-shell-rail-w,48px)] md:pl-[calc(1.5%+9px)] md:pr-[1.5%]" : undefined}>
      <p className="w-[97%] text-dense text-text-light-gray" data-testid="blocked-view-rule">
        {rule}
      </p>
    </div>
  );
}
