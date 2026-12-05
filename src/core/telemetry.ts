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
let onTierChange: TierChangeListener | null = null;
const tierChangeListeners = new Set<TierChangeListener>();

export let qualityTier = 0;
export let isGlassDowngraded = false;
export let qualityUpgrades = 0;
export let qualityDowngrades = 0;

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
    if (isGlassDowngraded || qualityTier <= 0) return;

    const remaining = recoveryAt - Date.now();
    if (remaining > 0) {
        recoveryTimer = setTimeout(recoverQualityAfterQuietPeriod, remaining);
        return;
    }
    jankStreakCount = 0;
    prevJankOlder = -Infinity;
    prevJankNewer = -Infinity;
    applyQualityTier(qualityTier - 1);
    scheduleQualityRecovery();
}

export function scheduleQualityRecovery(): void {
    if (isGlassDowngraded || qualityTier <= 0) return;
    recoveryAt = Date.now() + recoveryCooldownMs;
    recoveryTimer ??= setTimeout(recoverQualityAfterQuietPeriod, recoveryCooldownMs);
}

export function applyQualityTier(tier: number): void {
    if (qualityTier === tier) return;
    const prevTier = qualityTier;
    const now = Date.now();
    if (tier < qualityTier) {
        qualityUpgrades++;
        lastUpgradeAt = now;
        if (tier <= 0) {
            recoveryCooldownMs = QUALITY_RECOVERY_MS;
        }
    } else {
        qualityDowngrades++;
        if (lastUpgradeAt > 0 && now - lastUpgradeAt <= BOUNCE_BACK_WINDOW_MS) {
            recoveryCooldownMs = Math.min(MAX_RECOVERY_COOLDOWN_MS, recoveryCooldownMs * 2);
        }
    }
    qualityTier = tier;
    onTierChange?.(tier, prevTier);
    for (const listener of tierChangeListeners) {
        listener(tier, prevTier);
    }
}

export function recordActiveRenderFrame(timestamp?: number, isBurstStart = false): void {
    if (isGlassDowngraded || hasLoafSupport) return;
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
    if (isGlassDowngraded) return;
    if (qualityTier > 0) scheduleQualityRecovery();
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
    if (recoveryTimer === null && qualityTier > 0 && !isGlassDowngraded) {
        scheduleQualityRecovery();
    }
    if (loafObserver || typeof PerformanceObserver !== "function") return;
    try {
        if (PerformanceObserver.supportedEntryTypes?.includes("long-animation-frame")) {
            hasLoafSupport = true;
            loafObserver = new PerformanceObserver((list) => {
                if (typeof document !== "undefined" && document.hidden) return;
                for (const entry of list.getEntries()) {
                    const loaf = entry as PerformanceEntry & { blockingDuration?: number };
                    if (loaf.duration > 50 && ((loaf.blockingDuration ?? 0) > 0 || loaf.duration > 85)) {
                        recordJankFrame(loaf.startTime + loaf.duration);
                    }
                }
            });
            loafObserver.observe({ type: "long-animation-frame", buffered: false });
        }
    } catch {
    }
}

export function disconnectLoafTelemetry(): void {
    if (loafObserver) {
        loafObserver.disconnect();
        loafObserver = null;
    }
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
    qualityTier = 0;
    isGlassDowngraded = false;
    qualityUpgrades = 0;
    qualityDowngrades = 0;
    tierChangeListeners.clear();
    disconnectLoafTelemetry();
}
