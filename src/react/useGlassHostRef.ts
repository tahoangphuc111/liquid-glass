import { useCallback, useRef, useState, type ForwardedRef } from "react";

export function useGlassHostRef(ref: ForwardedRef<HTMLElement>, customHost: boolean) {
    const target = useRef<HTMLElement | null>(null);
    const [, setHost] = useState<HTMLElement | null>(null);
    const setMergedRef = useCallback(
        (node: HTMLElement | null) => {
            target.current = node;
            // A custom component can replace its DOM node without rendering its parent.
            // Let the existing effects bind it after the new options have committed.
            if (customHost) setHost(node);
            if (typeof ref === "function") {
                const cleanup: unknown = ref(node);
                if (node !== null && typeof cleanup === "function") {
                    return () => {
                        target.current = null;
                        if (customHost) setHost(null);
                        cleanup();
                    };
                }
            } else if (ref) {
                ref.current = node;
            }
        },
        [ref, customHost],
    );
    return [target, setMergedRef] as const;
}
