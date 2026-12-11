import ReadOnlyUndoProvider from "./ReadOnlyUndoProvider";

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <ReadOnlyUndoProvider>{children}</ReadOnlyUndoProvider>;
}
