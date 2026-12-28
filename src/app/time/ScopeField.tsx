import type { ReactNode } from "react";

export function ScopeField({
  label,
  children,
  containerOnly = false,
}: {
  label: string;
  children: ReactNode;
  containerOnly?: boolean;
}) {
  const content = (
    <>
      <span className="text-[12px] font-medium text-text-light-gray">{label}</span>
      {children}
    </>
  );
  if (containerOnly) {
    return <div className="flex min-w-0 flex-col gap-1.5">{content}</div>;
  }
  return (
    <label className="flex min-w-0 flex-col gap-1.5">
      {content}
    </label>
  );
}
