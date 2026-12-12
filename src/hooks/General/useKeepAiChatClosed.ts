import { useRecoilValue } from "@/lib/state";
import { keepAiChatClosedAtom } from "@/store";

export function useKeepAiChatClosed() {
  const keepAiChatClosed = useRecoilValue(keepAiChatClosedAtom);
  return { keepAiChatClosed: keepAiChatClosed, ready: true };
}
