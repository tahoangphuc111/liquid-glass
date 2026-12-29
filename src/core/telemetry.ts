import { notifySubscribers } from "./subscriptions.js";

const JANK_WINDOW_MS = 1000;
const QUALITY_RECOVERY_MS = 3000;
const MAX_RECOVERY_COOLDOWN_MS = 30000;
const BOUNCE_BACK_WINDOW_MS = 10000;
const ACTIVE_FRAME_JANK_THRESHOLD_MS = 42;
const ACTIVE_FRAME_IDLE_GAP_MS = 500;
const OVERLOAD_RECOVERY_MS = 10000;
const OVERLOAD_FRAME_COUNT = 6;

export type TierChangeListener = (tier: number, prevTier: number) => void;

let prevJankOlder = -Infinity;
let prevJankNewer = -Infinity;
let jankStreakCount = 0;
let recoveryTimer: ReturnType<typeof setTimeout> | null = null;
let recoveryEpoch = 0;
let recoveryAt = 0;
let recoveryCooldownMs = QUALITY_RECOVERY_MS;
let lastUpgradeAt = 0;
let loafObserver: PerformanceObserver | null = null;
let hasLoafSupport = false;
let lastActiveRenderTimestamp = -Infinity;
let minQualityTier = 0;
let onTierChange: TierChangeListener | null = null;
let tierCallbackId = 0;
const tierTransitions: Array<{ tier: number; previous: number; cutoff: number }> = [];
const tierChangeListeners = new Map<TierChangeListener, number>();
let lastListenerId = 0;

const overloadFrames: number[] = [];
let overloadTimer: ReturnType<typeof setTimeout> | null = null;
let overloadRecoveryAt = 0;
let observingCooldown = false;
const pressureListeners = new Set<() => void>();
export let isRenderOverloaded = false;

export function subscribeRenderPressure(listener: () => void): () => void {
    const subscription = () => listener();
    pressureListeners.add(subscription);
    return () => {
        if (!pressureListeners.delete(subscription)) return;
        if (!pressureListeners.size && observingCooldown) disconnectLoafTelemetry();
    };
}

export function notifyRenderPressure(): void {
    notifySubscribers(pressureListeners, undefined);
}

function setOverloaded(value: boolean): void {
    if (isRenderOverloaded === value) return;
    isRenderOverloaded = value;
    overloadFrames.length = 0;
    queueMicrotask(() => {
        if (isRenderOverloaded === value) notifyRenderPressure();
    });
}

function recoverAfterOverload(): void {
    const remaining = overloadRecoveryAt - Date.now();
    if (remaining > 0) {
        overloadTimer = setTimeout(recoverAfterOverload, remaining);
        return;
    }
    overloadTimer = null;
    if (observingCooldown) disconnectLoafTelemetry();
    lastUpgradeAt = Date.now();
    setOverloaded(false);
    scheduleQualityRecovery();
}

function scheduleOverloadRecovery(): void {
    const delay = Math.max(OVERLOAD_RECOVERY_MS, recoveryCooldownMs);
    overloadRecoveryAt = Date.now() + delay;
    overloadTimer ??= setTimeout(recoverAfterOverload, delay);
}

export let qualityTier = 0;
export let isGlassDowngraded = false;
export let qualityUpgrades = 0;
export let qualityDowngrades = 0;

export function setMinimumQualityTier(tier: number): void {
    if (!Number.isFinite(tier)) return;
    minQualityTier = Math.min(2, Math.max(0, Math.trunc(tier)));
    applyQualityTier(Math.max(qualityTier, minQualityTier));
    if (qualityTier <= minQualityTier && recoveryTimer !== null) {
        clearTimeout(recoveryTimer);
        recoveryTimer = null;
    }
}

export function setTierChangeCallback(callback: TierChangeListener | null): void {
    if (onTierChange === callback) return;
    onTierChange = callback;
    tierCallbackId = ++lastListenerId;
}

export function addTierChangeListener(listener: TierChangeListener): () => void {
    const id = tierChangeListeners.get(listener) ?? ++lastListenerId;
    tierChangeListeners.set(listener, id);
    return () => {
        if (tierChangeListeners.get(listener) === id) tierChangeListeners.delete(listener);
    };
}

export function removeTierChangeListener(listener: TierChangeListener): void {
    tierChangeListeners.delete(listener);
}

function changeTierWithRecovery(tier: number): void {
    const epoch = recoveryEpoch;
    applyQualityTier(tier);
    // A tier listener may have paused telemetry or destroyed the last owner.
    if (epoch === recoveryEpoch) scheduleQualityRecovery();
}

function recoverQualityAfterQuietPeriod(): void {
    recoveryTimer = null;
    if (isGlassDowngraded || isRenderOverloaded || qualityTier <= minQualityTier) return;

    const remaining = recoveryAt - Date.now();
    if (remaining > 0) {
        recoveryTimer = setTimeout(recoverQualityAfterQuietPeriod, remaining);
        return;
    }
    jankStreakCount = 0;
    prevJankOlder = -Infinity;
    prevJankNewer = -Infinity;
    changeTierWithRecovery(Math.max(minQualityTier, qualityTier - 1));
}

export function scheduleQualityRecovery(): void {
    if (isGlassDowngraded || isRenderOverloaded || qualityTier <= minQualityTier) return;
    recoveryAt = Date.now() + recoveryCooldownMs;
    recoveryTimer ??= setTimeout(recoverQualityAfterQuietPeriod, recoveryCooldownMs);
}

export function applyQualityTier(tier: number): void {
    if (!Number.isFinite(tier)) return;
    const clampedTier = Math.min(2, Math.max(0, Math.trunc(tier)));
    if (qualityTier === clampedTier) return;
    const prevTier = qualityTier;
    const now = Date.now();
    if (clampedTier < qualityTier) {
        qualityUpgrades++;
        lastUpgradeAt = now;
        if (clampedTier <= minQualityTier) {
            recoveryCooldownMs = QUALITY_RECOVERY_MS;
        }
    } else {
        qualityDowngrades++;
        if (lastUpgradeAt > 0 && now - lastUpgradeAt <= BOUNCE_BACK_WINDOW_MS) {
            recoveryCooldownMs = Math.min(MAX_RECOVERY_COOLDOWN_MS, recoveryCooldownMs * 2);
        }
    }
    overloadFrames.length = 0;
    qualityTier = clampedTier;
    // A listener can synchronously request another tier. Finish delivering this
    // transition to the current subscribers before announcing the next one.
    tierTransitions.push({ tier: clampedTier, previous: prevTier, cutoff: lastListenerId });
    if (tierTransitions.length > 1) return;
    try {
        for (const { tier, previous, cutoff } of tierTransitions) {
            try {
                if (tierCallbackId <= cutoff) onTierChange?.(tier, previous);
            } catch (error) {
                console.error("[LiquidGlass] Quality transition failed", error);
            }
            // Map iteration skips removals. New and re-added listeners occur
            // after the cutoff captured when this tier actually changed.
            for (const [listener, id] of tierChangeListeners) {
                if (id > cutoff) break;
                try {
                    listener(tier, previous);
                } catch (error) {
                    console.error("[LiquidGlass] Quality listener failed", error);
                }
            }
        }
    } finally {
        tierTransitions.length = 0;
    }
}

export function recordActiveRenderFrame(timestamp?: number, isBurstStart = false): void {
    if (isGlassDowngraded || (hasLoafSupport && loafObserver !== null)) return;
    if (typeof document !== "undefined" && document.hidden) {
        lastActiveRenderTimestamp = -Infinity;
        return;
    }
    const now =
        typeof timestamp === "number" && Number.isFinite(timestamp)
            ? timestamp
            : typeof performance !== "undefined"
              ? performance.now()
              : Date.now();
    if (isBurstStart || lastActiveRenderTimestamp <= -1e12) {
        lastActiveRenderTimestamp = now;
        return;
    }
    const delta = now - lastActiveRenderTimestamp;
    lastActiveRenderTimestamp = now;
    if (delta > ACTIVE_FRAME_JANK_THRESHOLD_MS && delta < ACTIVE_FRAME_IDLE_GAP_MS) {
        recordJankFrame(now);
    }
}

export function recordRenderDuration(start: number, end: number): void {
    if (end - start > ACTIVE_FRAME_JANK_THRESHOLD_MS && !loafObserver && typeof document !== "undefined" && !document.hidden) {
        recordJankFrame(end);
    }
}

export function recordJankFrame(timestamp: number): void {
    if (!Number.isFinite(timestamp) || isGlassDowngraded) return;
    if (isRenderOverloaded) {
        scheduleOverloadRecovery();
        return;
    }
    if (qualityTier > minQualityTier) scheduleQualityRecovery();
    if (qualityTier >= 2) {
        if (timestamp < (overloadFrames.at(-1) ?? -Infinity)) overloadFrames.length = 0;
        while (overloadFrames.length && timestamp - overloadFrames[0]! > JANK_WINDOW_MS) overloadFrames.shift();
        overloadFrames.push(timestamp);
        if (overloadFrames.length >= OVERLOAD_FRAME_COUNT) {
            if (lastUpgradeAt && Date.now() - lastUpgradeAt <= BOUNCE_BACK_WINDOW_MS) {
                recoveryCooldownMs = Math.min(MAX_RECOVERY_COOLDOWN_MS, Math.max(OVERLOAD_RECOVERY_MS, recoveryCooldownMs) * 2);
            }
            setOverloaded(true);
            scheduleOverloadRecovery();
        }
        return;
    }

    if (
        jankStreakCount >= 2 &&
        Math.max(timestamp, prevJankNewer) - Math.min(timestamp, prevJankOlder) <= JANK_WINDOW_MS
    ) {
        jankStreakCount = 0;
        prevJankOlder = -Infinity;
        prevJankNewer = -Infinity;
        changeTierWithRecovery(qualityTier + 1);
        return;
    }

    if (jankStreakCount === 0) {
        prevJankNewer = timestamp;
        jankStreakCount = 1;
    } else {
        if (timestamp >= prevJankNewer) {
            prevJankOlder = prevJankNewer;
            prevJankNewer = timestamp;
        } else if (timestamp > prevJankOlder) {
            prevJankOlder = timestamp;
        }
        jankStreakCount = 2;
    }
}

export function downgradeLiquidGlass(): void {
    isGlassDowngraded = true;
    if (overloadTimer !== null) clearTimeout(overloadTimer);
    overloadTimer = null;
    setOverloaded(false);
    disconnectLoafTelemetry();
}

export function initLoafTelemetry(): void {
    observingCooldown = false;
    if (recoveryTimer === null && qualityTier > minQualityTier && !isGlassDowngraded) {
        scheduleQualityRecovery();
    }
    if (loafObserver || typeof PerformanceObserver !== "function") return;
    try {
        if (PerformanceObserver.supportedEntryTypes?.includes("long-animation-frame")) {
            const observer = new PerformanceObserver((list) => {
                if (typeof document !== "undefined" && document.hidden) return;
                for (const entry of list.getEntries()) {
                    if (loafObserver !== observer) break;
                    const loaf = entry as PerformanceEntry & { blockingDuration?: number };
                    if (loaf.duration > 50 && ((loaf.blockingDuration ?? 0) > 0 || loaf.duration > 85)) {
                        recordJankFrame(loaf.startTime + loaf.duration);
                    }
                }
            });
            observer.observe({ type: "long-animation-frame", buffered: false });
            loafObserver = observer;
            hasLoafSupport = true;
        }
    } catch {
        loafObserver = null;
        hasLoafSupport = false;
    }
}

export function disconnectLoafTelemetry(keepDuringOverload = false): void {
    observingCooldown = keepDuringOverload && isRenderOverloaded && loafObserver !== null && pressureListeners.size > 0;
    if (observingCooldown) return;
    recoveryEpoch++;
    if (loafObserver) {
        loafObserver.disconnect();
        loafObserver = null;
    }
    hasLoafSupport = false;
    if (recoveryTimer !== null) {
        clearTimeout(recoveryTimer);
        recoveryTimer = null;
    }
}

export function resetTelemetryForTesting(): void {
    prevJankOlder = -Infinity;
    prevJankNewer = -Infinity;
    jankStreakCount = 0;
    recoveryAt = 0;
    recoveryCooldownMs = QUALITY_RECOVERY_MS;
    lastUpgradeAt = 0;
    hasLoafSupport = false;
    lastActiveRenderTimestamp = -Infinity;
    minQualityTier = 0;
    qualityTier = 0;
    isGlassDowngraded = false;
    qualityUpgrades = 0;
    qualityDowngrades = 0;
    tierChangeListeners.clear();
    pressureListeners.clear();
    if (overloadTimer !== null) clearTimeout(overloadTimer);
    overloadTimer = null;
    overloadRecoveryAt = 0;
    isRenderOverloaded = false;
    overloadFrames.length = 0;
    disconnectLoafTelemetry();
}
