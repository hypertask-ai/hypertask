import { useTaskContext } from "@/lib/contexts/TaskDetail/TaskProvider";
import { useRecoilValue } from "@/lib/state";
import { currentUserAtom } from "@/store";

export function useTicketViewer() {
  const signedIn = useRecoilValue(currentUserAtom);
  const { viewer } = useTaskContext();
  return signedIn ?? viewer ?? null;
}
