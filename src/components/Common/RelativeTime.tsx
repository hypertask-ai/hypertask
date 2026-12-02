"use client";
import { useSyncExternalStore } from "react";
import formatDateDifference from "@/utils/generateTime";
import { useFlag } from "@/hooks/useFlag";

const subscribe = () => () => {};
const getSnapshot = () => true;
const getServerSnapshot = () => false;

const RelativeTime = ({
  date,
  reminder,
}: {
  date: string | Date | null | undefined;
  reminder?: boolean;
}) => {
  const hydrated = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const holdSpace = useFlag("htpr-9827-page-layout-stability");
  if (holdSpace) {
    return (
      <span key={String(hydrated)} suppressHydrationWarning className="tabular-nums">
        {formatDateDifference(date ?? null, reminder)}
      </span>
    );
  }
  return <>{hydrated ? formatDateDifference(date ?? null, reminder) : null}</>;
};

export default RelativeTime;
