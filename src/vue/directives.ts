import type { ObjectDirective } from "vue";
import type { LiquidGlassSliderOptions } from "../core/types.js";
import { glassSlider, glassSwitch, liquidGlass, type GlassBinding } from "../core/bindings.js";

function directive<E extends HTMLElement, O>(
    mount: (element: E, value?: O) => GlassBinding<O>,
): ObjectDirective<E, O | undefined> {
    const bindings = new WeakMap<E, { current?: GlassBinding<O>; failed?: boolean }>();
    function attach(element: E, value?: O) {
        // Vue may flush this hook after beforeUnmount removed the pending entry.
        const owner = bindings.get(element);
        if (!owner || owner.current) return;
        owner.failed = false;
        let binding: GlassBinding<O>;
        try {
            binding = mount(element, value);
        } catch (error) {
            // Vue can handle the error and keep the same element for later updates.
            owner.failed = true;
            throw error;
        }
        if (bindings.get(element) === owner) owner.current = binding;
        else binding.destroy();
    }

    return {
        deep: true,
        beforeMount(element) {
            bindings.set(element, {});
        },
        mounted(element, { value }) {
            attach(element, value);
        },
        updated(element, { value }) {
            const owner = bindings.get(element);
            if (owner?.failed) attach(element, value);
            else owner?.current?.update(value);
        },
        beforeUnmount(element) {
            const binding = bindings.get(element)?.current;
            bindings.delete(element);
            binding?.destroy();
        },
    };
}

export const vLiquidGlass = directive(liquidGlass);
export const vGlassSwitch = directive(glassSwitch);

// Vue captures the current DOM parent before patching a component root.
// A replacement root can therefore land in the already detached slider wrapper.
const replacements = new WeakMap<HTMLInputElement, () => void>();
export const vGlassSlider = directive<HTMLInputElement, LiquidGlassSliderOptions>((input, options) => {
    const binding = glassSlider(input, options);
    const wrapper = input.parentNode;
    const tail = input.previousSibling;
    return {
        update: binding.update,
        destroy() {
            const parent = wrapper?.parentNode;
            const anchor = wrapper?.nextSibling;
            if (parent && tail && input.parentNode === wrapper) {
                replacements.set(input, () => {
                    while (tail.parentNode === wrapper && tail.nextSibling) {
                        parent.insertBefore(tail.nextSibling, anchor?.parentNode === parent ? anchor : null);
                    }
                });
            }
            binding.destroy();
        },
    };
});
vGlassSlider.unmounted = input => {
    const restore = replacements.get(input);
    replacements.delete(input);
    restore?.();
};
