const JANK_WINDOW_MS = 1000;
const QUALITY_RECOVERY_MS = 3000;
const MAX_RECOVERY_COOLDOWN_MS = 30000;
const BOUNCE_BACK_WINDOW_MS = 10000;
const ACTIVE_FRAME_JANK_THRESHOLD_MS = 42;
const ACTIVE_FRAME_IDLE_GAP_MS = 500;

export type TierChangeListener = (tier: number, prevTier: number) => void;

let prevJankOlder = -Infinity;
let prevJankNewer = -Infinity;
let jankStreakCount = 0;
let recoveryTimer: ReturnType<typeof setTimeout> | null = null;
let recoveryAt = 0;
let recoveryCooldownMs = QUALITY_RECOVERY_MS;
let lastUpgradeAt = 0;
let loafObserver: PerformanceObserver | null = null;
let hasLoafSupport = false;
let lastActiveRenderTimestamp = -Infinity;
let minQualityTier = 0;
let onTierChange: TierChangeListener | null = null;
const tierChangeListeners = new Set<TierChangeListener>();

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
    onTierChange = callback;
}

export function addTierChangeListener(listener: TierChangeListener): () => void {
    tierChangeListeners.add(listener);
    return () => {
        tierChangeListeners.delete(listener);
    };
}

export function removeTierChangeListener(listener: TierChangeListener): void {
    tierChangeListeners.delete(listener);
}

function recoverQualityAfterQuietPeriod(): void {
    recoveryTimer = null;
    if (isGlassDowngraded || qualityTier <= minQualityTier) return;

    const remaining = recoveryAt - Date.now();
    if (remaining > 0) {
        recoveryTimer = setTimeout(recoverQualityAfterQuietPeriod, remaining);
        return;
    }
    jankStreakCount = 0;
    prevJankOlder = -Infinity;
    prevJankNewer = -Infinity;
    applyQualityTier(Math.max(minQualityTier, qualityTier - 1));
    scheduleQualityRecovery();
}

export function scheduleQualityRecovery(): void {
    if (isGlassDowngraded || qualityTier <= minQualityTier) return;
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
    qualityTier = clampedTier;
    if (onTierChange) {
        try {
            onTierChange(clampedTier, prevTier);
        } catch {
        }
    }
    for (const listener of Array.from(tierChangeListeners)) {
        if (!tierChangeListeners.has(listener)) continue;
        try {
            listener(clampedTier, prevTier);
        } catch {
        }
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

export function recordJankFrame(timestamp: number): void {
    if (!Number.isFinite(timestamp) || isGlassDowngraded) return;
    if (qualityTier > minQualityTier) scheduleQualityRecovery();
    if (qualityTier >= 2) return;

    if (
        jankStreakCount >= 2 &&
        Math.max(timestamp, prevJankNewer) - Math.min(timestamp, prevJankOlder) <= JANK_WINDOW_MS
    ) {
        jankStreakCount = 0;
        prevJankOlder = -Infinity;
        prevJankNewer = -Infinity;
        applyQualityTier(qualityTier + 1);
        scheduleQualityRecovery();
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
    disconnectLoafTelemetry();
}

export function initLoafTelemetry(): void {
    if (recoveryTimer === null && qualityTier > minQualityTier && !isGlassDowngraded) {
        scheduleQualityRecovery();
    }
    if (loafObserver || typeof PerformanceObserver !== "function") return;
    try {
        if (PerformanceObserver.supportedEntryTypes?.includes("long-animation-frame")) {
            const observer = new PerformanceObserver((list) => {
                if (typeof document !== "undefined" && document.hidden) return;
                for (const entry of list.getEntries()) {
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

export function disconnectLoafTelemetry(): void {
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
    disconnectLoafTelemetry();
}
