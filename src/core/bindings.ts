import { computeMergedOptionPatch } from "./config.js";
import { createLiquidGlass } from "./controller.js";
import { createGlassSlider } from "./slider.js";
import { createGlassSwitch } from "./switch.js";
import type {
    LiquidGlassOptions,
    LiquidGlassSliderOptions,
    LiquidGlassSwitchOptions,
} from "./types.js";

export interface GlassBinding<Options> {
    update(options?: Options): void;
    destroy(): void;
}

// Only snapshot value options. Scene nodes, canvases and callbacks stay live references.
function snapshotLayer<T extends LiquidGlassOptions>(options: T): T {
    const copy = { ...options };
    const tilt = copy.lightTilt;
    if (tilt && typeof tilt === "object") {
        copy.lightTilt = { horizontal: tilt.horizontal, vertical: tilt.vertical };
    }
    return copy;
}

function snapshotOptions<T extends LiquidGlassSwitchOptions>(options?: T): T {
    if (!options) return {} as T;
    const copy = snapshotLayer(options);
    const bounds = copy.dragBounds;
    if (bounds && typeof bounds === "object" && !("nodeType" in bounds)) {
        const prototype = Object.getPrototypeOf(bounds);
        if (prototype === Object.prototype || prototype === null) copy.dragBounds = { ...bounds };
    }
    if (copy.trackOptions) copy.trackOptions = snapshotLayer(copy.trackOptions);
    if (copy.gliderOptions) copy.gliderOptions = snapshotLayer(copy.gliderOptions);
    return copy;
}

// A callback can queue another full value (or an Alpine disable) and then
// throw. Finish the queued work before reporting errors to the outer caller.
// Each step must consume its pending operation before calling user code.
export function createBindingFlush(hasPending: () => boolean, discardValue: () => void, applyNext: () => void) {
    let applying = false;
    return () => {
        if (applying) return;
        applying = true;
        let errors: unknown[] | undefined;
        try {
            while (hasPending()) {
                try {
                    applyNext();
                } catch (error) {
                    (errors ??= []).push(error);
                    // A failing mount can keep enqueuing itself. After a failed
                    // recovery, drop further values but still honor a disable.
                    if (errors.length > 1) discardValue();
                }
            }
        } finally {
            applying = false;
        }
        if (errors?.length === 1) throw errors[0];
        if (errors) throw new AggregateError(errors, "Multiple glass binding operations failed");
    };
}

// Framework bindings receive the entire next value. The controller expects a
// patch, including explicit resets for options removed from that value.
function bind<
    ElementType extends HTMLElement,
    Options extends LiquidGlassOptions,
    Instance extends { update(patch: Partial<Options>): void; destroy(): void },
>(
    create: (element: ElementType, options: Options) => Instance,
    rules?: {
        remount?(previous: Options, next: Options, instance: Instance): Options | undefined;
        preparePatch?(patch: Partial<Options>, next: Options, instance: Instance): void;
    },
) {
    return (element: ElementType, options?: Options): GlassBinding<Options> => {
        let previous = snapshotOptions(options);
        let instance: Instance | undefined = create(element, previous);
        let pending: Options | undefined;
        let retryKeys: (keyof Options)[] | undefined;
        let destroyed = false;
        const flush = createBindingFlush(() => !destroyed && !!pending, () => { pending = undefined; }, () => {
            const next = pending!;
            pending = undefined;
            const replacement = instance && rules?.remount?.(previous, next, instance);
            if (!instance || replacement) {
                const old = instance;
                instance = undefined;
                old?.destroy();
                if (destroyed) return;
                retryKeys = undefined;
                instance = create(element, replacement ?? next);
                if (destroyed) instance.destroy();
            } else {
                const patch = computeMergedOptionPatch(previous, next);
                // A throwing callback can leave some or all of a patch
                // applied. Reconcile those fields on the next full value.
                if (retryKeys) for (const key of retryKeys) patch[key] = next[key];
                rules?.preparePatch?.(patch, next, instance);
                if (Object.keys(patch).length) {
                    try {
                        instance.update(patch);
                        retryKeys = undefined;
                    } catch (error) {
                        retryKeys = Object.keys(patch) as (keyof Options)[];
                        throw error;
                    }
                }
            }
            previous = next;
        });
        return {
            update(options) {
                if (destroyed) return;
                // Engine callbacks may supply a newer full value before a controller
                // finishes its update. Diff it against the last completed operation.
                pending = snapshotOptions(options);
                flush();
            },
            destroy() {
                if (destroyed) return;
                destroyed = true;
                pending = undefined;
                instance?.destroy();
            },
        };
    };
}

export const liquidGlass = bind(createLiquidGlass);
export const glassSwitch = bind<HTMLElement, LiquidGlassSwitchOptions, ReturnType<typeof createGlassSwitch>>(createGlassSwitch, {
    // The controller takes ownership of its glider only at creation.
    remount(previous, next, instance) {
        if ((previous.gliderElement ?? null) === (next.gliderElement ?? null)) return;
        return next.value === undefined ? { ...next, defaultValue: instance.value } : next;
    },
    preparePatch(patch, next, instance) {
        if (next.value !== undefined && next.value !== instance.value) patch.value = next.value;
    },
});
export const glassSlider = bind<HTMLInputElement, LiquidGlassSliderOptions, ReturnType<typeof createGlassSlider>>(createGlassSlider, {
    preparePatch(patch, next) {
        // A source-only controller patch implicitly clears the external canvas.
        if ("sceneElement" in patch && next.sceneCanvas) patch.sceneCanvas = next.sceneCanvas;
    },
});
