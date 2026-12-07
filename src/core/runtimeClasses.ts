const runtimeClassSyncRegistry = new WeakMap<Element, Set<() => void>>();

export function registerGlassRuntimeClassSync(
    element: Element,
    syncCallback: () => void,
): () => void {
    let callbacks = runtimeClassSyncRegistry.get(element);
    if (!callbacks) {
        callbacks = new Set();
        runtimeClassSyncRegistry.set(element, callbacks);
    }
    callbacks.add(syncCallback);

    let active = true;
    return () => {
        if (!active) return;
        active = false;
        const registered = runtimeClassSyncRegistry.get(element);
        if (!registered) return;
        registered.delete(syncCallback);
        if (registered.size === 0) {
            runtimeClassSyncRegistry.delete(element);
        }
    };
}

export function resyncGlassRuntimeClasses(element: Element | null | undefined): void {
    if (!element) return;
    const callbacks = runtimeClassSyncRegistry.get(element);
    if (!callbacks || callbacks.size === 0) return;
    if (callbacks.size === 1) {
        for (const callback of callbacks) callback();
        return;
    }
    for (const callback of Array.from(callbacks)) {
        if (callbacks.has(callback)) callback();
    }
}
