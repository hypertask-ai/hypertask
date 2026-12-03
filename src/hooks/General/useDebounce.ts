import { debounce } from "@/utils/helperFunctions/helperFunctions";
import { useEffect, useMemo, useRef } from "react";

const useDebounce = (callback: () => void, waitTime: number): (() => void) => {
  const ref = useRef<(() => void) | undefined>(undefined);

  useEffect(() => {
    ref.current = callback;
  }, [callback]);

  const debouncedCallback = useMemo(() => {
    const func = () => {
      ref.current?.();
    };

    return debounce(func, waitTime);
  }, [waitTime]);

  return debouncedCallback;
};

export default useDebounce
