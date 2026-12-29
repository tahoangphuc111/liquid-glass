import { createBindingFlush, glassSlider, glassSwitch, liquidGlass, type GlassBinding } from "../core/bindings.js";

interface AlpineUtilities {
    evaluateLater(expression: string): (receive: (value: unknown) => void) => void;
    effect(run: () => void): void;
    cleanup(dispose: () => void): void;
}

type Handler = (element: HTMLElement, binding: { expression?: string }, utilities: AlpineUtilities) => void;

export interface GlassAlpine {
    directive(name: string, handler: Handler): void;
}

function directive<O>(mount: (element: HTMLElement, options?: O) => GlassBinding<O>): Handler {
    return (element, { expression }, { evaluateLater, effect, cleanup }) => {
        let binding: GlassBinding<O> | undefined;
        let generation = 0;
        let disposed = false;
        let release = false;
        let pending: { current: number; options?: O } | undefined;
        cleanup(() => {
            disposed = true;
            ++generation;
            pending = undefined;
            binding?.destroy();
            binding = undefined;
        });
        // Engine callbacks can evaluate the directive during updates (including
        // glider replacements) and while the previous controller releases a slot.
        const flush = createBindingFlush(() => !disposed && (release || !!pending), () => { pending = undefined; }, () => {
            // A later enable must mount fresh, even within the same callback.
            if (release) {
                release = false;
                const previous = binding;
                binding = undefined;
                previous?.destroy();
                return;
            }
            const latest = pending!;
            pending = undefined;
            if (latest.current !== generation) return;
            if (binding) binding.update(latest.options);
            else {
                const next = mount(element, latest.options);
                if (disposed) next.destroy();
                else binding = next;
            }
        });
        const apply = (current: number, value?: unknown) => {
            if (disposed || current !== generation) return;
            if (value === false) {
                release = true;
                pending = undefined;
            } else {
                pending = { current, options: value && typeof value === "object" ? value as O : undefined };
            }
            flush();
        };
        if (!expression) {
            apply(generation);
            return;
        }
        const read = evaluateLater(expression);
        effect(() => {
            if (disposed) return;
            const current = ++generation;
            read(value => apply(current, value));
        });
    };
}

export function liquidGlassPlugin(alpine: GlassAlpine): void {
    alpine.directive("glass", directive(liquidGlass));
    alpine.directive("glass-switch", directive(glassSwitch));
    alpine.directive("glass-slider", directive<Parameters<typeof glassSlider>[1]>((element, options) => {
        if (element.tagName !== "INPUT" || (element as HTMLInputElement).type !== "range") {
            throw new TypeError('x-glass-slider requires an <input type="range">');
        }
        return glassSlider(element as HTMLInputElement, options);
    }));
}
