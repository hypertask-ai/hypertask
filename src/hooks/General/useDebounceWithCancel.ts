import { debounceWithCancel } from "@/utils/helperFunctions/helperFunctions";
import { useEffect, useMemo, useRef } from "react";

type DebouncedCallback<TArgs extends unknown[]> = (...args: TArgs) => void;

const useDebounceWithCancel = <TArgs extends unknown[]>(
  callback: DebouncedCallback<TArgs>,
  waitTime: number,
  flushOnUnmount = false
): [DebouncedCallback<TArgs>, () => void, () => void] => {
  const ref = useRef<DebouncedCallback<TArgs> | undefined>(undefined);

  useEffect(() => {
    ref.current = callback;
  }, [callback]);

  const [debouncedCallback, cancel, flush] = useMemo(() => {
    const func = (...args: TArgs) => {
      ref.current?.(...args);
    };
    return debounceWithCancel(func, waitTime);
  }, [waitTime]);

  useEffect(
    () => {
      if (!flushOnUnmount) return;
      return () => flush();
    },
    [flush, flushOnUnmount]
  );

  return [debouncedCallback, cancel, flush];
};

export default useDebounceWithCancel
