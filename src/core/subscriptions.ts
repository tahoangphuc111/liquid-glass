// Deliver only to listeners present at the start that have not unsubscribed.
// Avoid a snapshot allocation on the common single-observer path.
export function notifySubscribers<T>(callbacks: Set<(value: T) => void>, value: T): void {
    function deliver(callback: (value: T) => void): void {
        try {
            callback(value);
        } catch (error) {
            console.error("[LiquidGlass] Observer callback failed", error);
        }
    }
    if (callbacks.size === 1) {
        deliver(callbacks.values().next().value!);
    } else if (callbacks.size > 1) {
        for (const callback of Array.from(callbacks)) {
            if (callbacks.has(callback)) deliver(callback);
        }
    }
}

interface ElementObserver {
    disconnect(): void;
    unobserve(target: Element): void;
}

// The native observer is shared until the last registration is released.
// A polyfill may be installed or replaced while elements are still mounted.
export function shareElementObserver<
    Ctor, Observer extends ElementObserver, Entry extends { target: Element }, Value,
>(
    create: (ctor: Ctor, callback: (entries: Entry[]) => void) => Observer,
    observe: (observer: Observer, target: Element) => void,
    read: (entry: Entry) => Value,
) {
    const targets = new Map<Element, { id: number; callbacks: Set<(value: Value) => void>; last?: Value }>();
    let lastTargetId = 0;
    let current: Observer | undefined;
    let constructor: Ctor | undefined;

    function reset() {
        current?.disconnect();
        current = undefined;
        constructor = undefined;
        targets.clear();
    }

    function subscribe(ctor: Ctor, target: Element, callback: (value: Value) => void, replay: boolean | "defer" = false) {
        let state = targets.get(target);
        if (!current || constructor !== ctor) {
            const replacement = create(ctor, (entries) => {
                // An earlier callback can unobserve and reobserve a later target.
                // Its old entry must not seed the new registration's replay cache.
                const lastObserved = lastTargetId;
                for (const entry of entries) {
                    if (current !== replacement) break;
                    const record = targets.get(entry.target);
                    if (!record || record.id > lastObserved) continue;
                    record.last = read(entry);
                    notifySubscribers(record.callbacks, record.last);
                }
            });
            try {
                for (const existing of targets.keys()) observe(replacement, existing);
                if (!state) observe(replacement, target);
            } catch (error) {
                replacement.disconnect();
                throw error;
            }
            current?.disconnect();
            current = replacement;
            constructor = ctor;
        } else if (!state) {
            try {
                observe(current, target);
            } catch (error) {
                // A polyfill may retain the target before throwing. Other
                // targets still need this observer, so roll back only this one.
                try { current.unobserve(target); } catch { /* Keep the original error. */ }
                throw error;
            }
        }
        if (!state) {
            state = { id: ++lastTargetId, callbacks: new Set() };
            targets.set(target, state);
        }

        let pending = replay === "defer" && state.last !== undefined;
        const subscription = (value: Value) => {
            pending = false;
            callback(value);
        };
        state.callbacks.add(subscription);
        const unsubscribe = () => {
            const record = targets.get(target);
            if (!record?.callbacks.delete(subscription) || record.callbacks.size) return;
            targets.delete(target);
            current?.unobserve(target);
            if (!targets.size) reset();
        };
        if (pending) {
            const last = state.last!;
            queueMicrotask(() => {
                if (!pending || !targets.get(target)?.callbacks.has(subscription)) return;
                try {
                    subscription(last);
                } catch (error) {
                    console.error("[LiquidGlass] Observer callback failed", error);
                }
            });
        } else if (replay === true && state.last !== undefined) {
            try {
                callback(state.last);
            } catch (error) {
                unsubscribe();
                throw error;
            }
        }
        return unsubscribe;
    }

    return { subscribe, reset };
}
