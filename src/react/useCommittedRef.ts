import { useEffect, useLayoutEffect, useRef } from "react";

export const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

// Mounted controllers must not see options from a suspended or abandoned render.
export function useCommittedRef<T>(value: T) {
    const ref = useRef(value);
    useIsomorphicLayoutEffect(() => {
        ref.current = value;
    }, [value]);
    return ref;
}
