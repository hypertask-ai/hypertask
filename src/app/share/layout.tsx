import { readOnlyUndoScope } from "@/hooks/General/useUndo";

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return readOnlyUndoScope(children);
}
