# SDKs and focused imports

Install `@tahoangphuc111/liquid-glass` once. Each subpath supports ESM, CommonJS and TypeScript. Use the framework already in your app. The Svelte actions and Alpine plugin do not load another copy of either framework.

## Svelte actions

```svelte
<script lang="ts">
    import { liquidGlass, glassSwitch, glassSlider } from "@tahoangphuc111/liquid-glass/svelte";
    let radius = $state(14);
</script>

<button use:liquidGlass={{ preset: "regular", radius }}>Save</button>
<nav use:glassSwitch={{ defaultValue: "home" }}>
    <button data-value="home">Home</button>
    <button data-value="files">Files</button>
</nav>
<label>
    Corner radius
    <input type="range" min="0" max="48" bind:value={radius} use:glassSlider />
</label>
```

Svelte calls the action on mount, forwards options to `update` and calls `destroy` on unmount. Each update supplies the full desired option object. Removing a key resets its override. Use the native input to set the slider value and range. Give each switch item a stable `data-value`.

## Alpine

Register the plugin once before starting Alpine.

```js
import Alpine from "alpinejs";
import { liquidGlassPlugin } from "@tahoangphuc111/liquid-glass/alpine";

Alpine.plugin(liquidGlassPlugin);
Alpine.start();
```

```html
<section x-data="{ enabled: true, radius: 18 }">
    <button @click="enabled = !enabled">Toggle effect</button>
    <article x-glass="enabled ? { radius, preset: 'clear' } : false">Preview</article>
    <input aria-label="Radius" type="range" min="0" max="36"
           x-model.number="radius" x-glass-slider>
    <nav x-glass-switch="{ defaultValue: 'recent' }">
        <button data-value="recent">Recent</button>
        <button data-value="saved">Saved</button>
    </nav>
</section>
```

An empty expression mounts with defaults. `false` destroys the binding, and a later options object mounts it again. The latest evaluation wins when promises finish out of order. Alpine also disposes bindings when it removes their directives.

## Vue 3 directives

Use local directives in `<script setup>` or install `app.use(LiquidGlassPlugin)` from `/vue` to register the same names globally.

```vue
<script setup lang="ts">
import { ref } from "vue";
import { vLiquidGlass, vGlassSwitch, vGlassSlider } from "@tahoangphuc111/liquid-glass/vue";
const radius = ref(16);
</script>

<template>
    <article v-liquid-glass="{ radius }">Preview</article>
    <input v-glass-slider v-model.number="radius" type="range" aria-label="Radius" />
    <nav v-glass-switch="{ defaultValue: 'a' }">
        <button data-value="a">A</button>
        <button data-value="b">B</button>
    </nav>
</template>
```

Directives watch nested option updates and release their controller before unmount. Choose one owner per element. Use the [Vue components and composables](./frameworks.md#vue-3) for provider defaults or imperative control. Pass `sceneElement` or `sceneCanvas` explicitly to a directive.

## Server rendering

```ts
import { buildGlassCssStyle, resolveGlassConfig } from "@tahoangphuc111/liquid-glass/ssr";

const options = { preset: "regular", engine: "css", theme: "light", radius: 20 } as const;
export const style = buildGlassCssStyle(options);
export const config = resolveGlassConfig(options);
```

Use `style` as a framework style object. Choose the same theme and engine for the initial server and client render to avoid differences from media queries and device capabilities. The entry also exports `GLASS_PRESETS`, `resolvePresetOptions` and `LIQUID_GLASS_STYLES`. Import `@tahoangphuc111/liquid-glass/styles.css` once for static styles. Create interactive controllers after mounting.

## Capture and disposal

```ts
import { acquireSharedSceneCapture } from "@tahoangphuc111/liquid-glass/capture";

export function watchPreview(source: HTMLElement, draw: (canvas: HTMLCanvasElement) => void) {
    const lease = acquireSharedSceneCapture(source, () => ({ pixelRatio: 1, radius: 16 }));
    const stop = lease.subscribe(draw);
    return {
        pause() { lease.setActive?.(false); },
        resume() { lease.setActive?.(true); },
        refresh() { lease.scheduleCapture(); },
        destroy() { stop(); lease.destroy(); },
    };
}
```

Leases for the same source share a canvas and negotiate quality once per scheduled frame. A subscriber may receive the latest frame immediately. The canvas is borrowed and mutable. Copy pixels you need to keep before the next draw. The last release clears the canvas. Pausing keeps ownership and can save work while offscreen. Each subscription has its own stop function.

Use `createSceneCaptureController` for a private canvas. `resolveCaptureDimensions` accepts finite, nonnegative CSS dimensions, a pixel ratio, a radius in CSS pixels and sharpness from 0 to 1. The result reports texture pixels after device limits. `captureDomToCanvas` is the lower-level drawing function. DOM capture approximates supported content, and asynchronous assets may require a later frame.

When a source moves to another same-origin document, call `scheduleCapture()` so its scheduler can switch windows and repaint. A capture in an iframe runs on that window's animation clock. Subscribe to receive the first canvas before reading its pixels.

The capture source defines a local scene. Its own opacity is ignored. Inside the scene, a visible child can override inherited visibility. Overlapping descendants of a translucent group are composited together with a temporary canvas when available. Captures use up to four simultaneous layers within a pixel budget of 2,097,152 on small-memory devices or 16,777,216 otherwise. When a layer exceeds those limits or a context is unavailable, opacity is approximated per draw. CSS stacking, filters and text layout can differ from native browser paint.

Dense radial and conic repeats use a sampled color ramp when canvas readback and patterns are available. Each document retains at most four such patterns totaling 262,144 pixels. Large patterns can be downsampled and thin bands can alias. The fallback expands at most 96 cycles. Linear repeats can use a one-dimensional repeating tile.

### Observing a borrowed canvas

```ts
import { getSharedSceneCaptureStats, subscribeSceneCanvas } from "@tahoangphuc111/liquid-glass/capture";

export function observePreview(canvas: HTMLCanvasElement) {
    return subscribeSceneCanvas(canvas, (frame, source) => {
        if (frame.width && frame.height) console.log(getSharedSceneCaptureStats(source));
    });
}
```

`subscribeSceneCanvas` returns a stop function for a live private or shared capture, or `null` for an unrelated or released canvas. Only future publications are delivered. Two registrations of the same callback are independent. The subscription acquires no lease and ends with its owner. A zero-sized publication signals loss of the previous image.

`getSharedSceneCaptureStats(source)` is also available from the root and `/diagnostics`. It returns `null` without a shared owner. Otherwise the constant-time snapshot includes total and active leases, active lease subscriptions, publication count (`frames`), canvas pixel dimensions, `urlCount` and `pendingImages`. Direct canvas observers are separate from `activeSubscriptions`.

The image reuse cache holds up to 128 entries. A controller also keeps the distinct URLs needed by its last frame so a larger scene can finish loading. Pausing preserves this working set. Repainting releases unused URLs and destroying the final lease releases the shared set. Memory therefore depends on the live scenes and decoded image sizes.

## WASM displacement maps

Use `/wasm` in a browser, a bundled Web Worker or a Node process with WebAssembly SIMD and Blob support. The module embeds its kernel. It needs no DOM, URL fetch or separate WASM file. Each worker has its own module state and cache.

```ts
// A module worker entry compiled by the app's bundler
import { createDisplacementMap, preloadGlassWasm } from "@tahoangphuc111/liquid-glass/wasm";

const ready = preloadGlassWasm();
self.onmessage = async ({ data }) => {
    const map = (await ready)
        ? createDisplacementMap(data.width, data.height, { preset: "regular", radius: 16 })
        : null;
    self.postMessage({ id: data.id, map });
};
```

`preloadGlassWasm()` starts asynchronous compilation when available. Concurrent calls share one initialization and resolve to a boolean. It is also exported at the package root. `initWasmSimdModule()` tries synchronous initialization first. During a pending asynchronous load the synchronous API returns `null` for a map. Await readiness before generating a batch. Use `onWasmReady(callback)` for a success notification and call the returned function to cancel. A ready instance calls the callback immediately. A failed attempt clears its listeners. Call `preloadGlassWasm()` again to retry and register any new listeners after starting that attempt. Synchronous map requests do not retry a failed initialization.

`createDisplacementMap(width, height, options?)` generates one texel per input pixel, independently of device pixel ratio. Both dimensions must be positive integers and their product must be at most `MAX_DISPLACEMENT_TEXELS` (136,000). The result is `null` for invalid dimensions, an unavailable kernel or a bitmap too large for its buffer. Very narrow material maps can hit the byte limit even below the texel limit, because each row is padded to a multiple of four bytes.

| Returned `layout` | BMP representation | `bitmapWidth` × `bitmapHeight` |
| --- | --- | --- |
| `"material"` | 8-bit grayscale with three stacked planes for horizontal displacement, vertical displacement and illumination | width × (3 × height) |
| `"rgba"` | 32-bit BMP containing the displacement channels | width × height |

Check the returned layout before decoding. Regular and Clear use the material path for compatible geometry. A directional override, for example, can select the 32-bit path. The result includes an `image/bmp` Blob and `maxDisplacement`. Cache hits can share the immutable Blob. If you call `URL.createObjectURL(map.blob)`, revoke your URL after use. The low-level `getWasmDisplacementBmp` takes already resolved geometry and scale.

## Diagnostics

```ts
import { getGlassDiagnostics, onQualityTierChange } from "@tahoangphuc111/liquid-glass/diagnostics";

const stop = onQualityTierChange((tier, previous) => {
    console.log(previous, tier, getGlassDiagnostics());
});
// During teardown
stop();
```

`getGlassDiagnostics()` returns a detached snapshot. The numeric tier ranges from 0 to 2, with higher numbers reducing render cost. `glass.qualityTier` may also show Lite or CSS fallback. The listener reports numeric transitions, with no initial replay. It receives each transition in order even when another listener changes the tier again.

| Field | Meaning |
| --- | --- |
| `svg` | Reserved and evictable device pixels for WASM/SVG, plus total and per-element limits. During a resize the reservation covers the larger of the old and pending areas. |
| `displacement` | Encoded bitmap cache entries, bytes and active blob URLs. GPU and decoded memory are separate. |
| `webgl` | Active and standby slots and the device context limit. |
| `glass` | Filter nodes, active elements, quality counters and WASM readiness. |
| `overloaded` | Whether sustained render pressure has triggered temporary load reduction. |

Use `getSvgBudgetStats`, `getWebglPoolStats`, `getDisplacementCacheStats` or `getLiquidGlassStats` for individual counters. The full snapshot traverses live filters. Sample it at diagnostic intervals. Use one module format throughout an app so all callers observe the same runtime.

### Diagnosing WebGL uploads

For a low-level `GlassWebglRenderer` created through the root entry, use `renderer.setSceneCanvas(canvas, 0, { validateUpload: true })` to check errors immediately. The second argument is sharpness. Check `renderer.hasSceneTexture` afterwards. The diagnostic mode consumes prior GL errors and drops the texture if the upload reports an error. It can force synchronization with the graphics driver. The default skips that polling, so GL errors reported only through the error queue can go undetected. This option belongs to the renderer, whose method signature differs from the surface controller's.

## Motion, optics and color

```ts
import { stepSpring } from "@tahoangphuc111/liquid-glass/motion";
import { buildOpticalLut, evaluateSellmeierIndex } from "@tahoangphuc111/liquid-glass/optics";
import { computeWcagContrastRatio } from "@tahoangphuc111/liquid-glass/color";

const next = stepSpring(0, 0, 1, 1 / 60, { stiffness: 420, gamma: 9.5 });
const lut = buildOpticalLut("convex_circle", evaluateSellmeierIndex(550));
const ratio = computeWcagContrastRatio("#111", "#fff");
```

Pass elapsed seconds to `stepSpring` and carry both `next.value` and `next.velocity` into the next step. Velocity uses value units per second. `stepSpringInPlace` accepts a precomputed propagator for repeated steps. Sellmeier wavelengths use nanometres. Treat lookup table bytes as shared, read-only data and call `lut.slice()` before editing. The color functions use normalized sRGB channels from 0 to 1. Compute contrast on opaque colors after compositing any transparency.

### Displacement along the bezel

Use the optics subpath to inspect the travel used by the WebGL renderer before scale, channel separation, interference and travel limits. Pass finite CSS pixel distances for bezel and thickness. Depth runs from 0 at the outer edge to 1 at the inner edge.

```ts
import {
    evaluateSvgSurfaceTerms, evaluateSvgRawDisplacement, resolveSvgPeakDisplacement,
} from "@tahoangphuc111/liquid-glass/optics";

const { height, unitTan } = evaluateSvgSurfaceTerms(0.25, "lip", 1.49);
const displacement = evaluateSvgRawDisplacement(0.25, "lip", 24, 4, 1.49);
const peak = resolveSvgPeakDisplacement("lip", 24, 4, 1.49);
```

The signed displacement equals `(24 * height + 4) * unitTan`. The peak estimates the maximum magnitude over 512 depth samples using a refractive index rounded to 0.001. It has a floor of 0.0001 for normalization. The sampled peak can differ slightly from a continuous maximum. These functions run without a DOM or WASM module.
