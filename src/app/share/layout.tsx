import { UndoProvider } from "@/hooks/General/useUndo";

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <UndoProvider readOnly>{children}</UndoProvider>;
}
