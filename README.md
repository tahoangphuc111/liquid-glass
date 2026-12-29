# liquid-glass

Optical refraction and glass displacement for Vanilla JS, React, Next.js, Vue 3, Svelte and Alpine.

The runtime chooses between WASM + SVG, WebGL, Lite and CSS based on device capacity, scene availability and accessibility settings.

On [very limited devices](./docs/advanced-and-styling.md#lite-mode), Lite keeps refraction, RGB dispersion and fixed edge highlights while dragging. It reuses a shared displacement map and works without WebGL or WebAssembly.

![liquid-glass interactive playground demo](./assets/demo.gif)

## Installation

```bash
npm install @tahoangphuc111/liquid-glass
```

Base styles are automatically bundled and injected on first use (including inside Shadow DOM), so `glassEffect()` and all components work out of the box with zero extra imports.

If you prefer loading a static stylesheet (for SSR zero-FOUC or strict CSP without inline `<style>`), import it once in your root stylesheet or entry file—auto-injection detects it and skips duplicates:

```ts
import "@tahoangphuc111/liquid-glass/styles.css";
```

For [Svelte actions, Alpine plugins, Vue directives and focused imports](./docs/sdks.md), use the matching subpath of the same package. Server rendering, capture, diagnostics, motion, optics and color each have a dedicated entry point. Use [`/wasm`](./docs/sdks.md#wasm-displacement-maps) to preload the embedded kernel and generate displacement maps in a Web Worker.

## Quick Start

### Vanilla JavaScript

Use `update()` to change an active surface and `destroy()` to release it when you remove the element. The `glassEffect` helper includes the base CSS automatically. Pass `observe: true` to watch for new elements, or use `glassEffect.css()` for an inline style object during server rendering.

```ts
import { createLiquidGlass, glassEffect } from "@tahoangphuc111/liquid-glass";

const element = document.querySelector<HTMLElement>(".glass-card")!;

const glass = createLiquidGlass(element, {
    surface: "convex_squircle",
    thickness: 48,
    bezel: 14,
    ior: 2.15,
    blur: 2,
    interactive: true,
    draggable: "elastic",
});

glassEffect(".glass-button", {
    pill: true,
    draggable: true,
    css: { padding: "10px 20px", "--lg-focus-color": "#38bdf8" },
});

const liveGlass = glassEffect({ observe: true });

const style = glassEffect.css({ preset: "frosted", radius: 24 });

glass.update({ thickness: 56 });

glass.destroy();
liveGlass.destroy();
```

#### Lite mode

In automatic mode, Chromium prepares Lite optics for round and pill-shaped Regular and Clear buttons with `draggable: "free"`. WebKit uses Lite for these controls over an image or a supported CSS background. With a canvas scene, it can use WebGL while contexts are available and keep all three effects through Lite when a context is unavailable. Explicit renderer settings take precedence over this drag optimization.

Standard hardware retains spring motion and release momentum. Reduced motion makes the glass track the pointer directly. Matching controls share displacement maps across light and dark themes. See [Lite rendering and limits](./docs/advanced-and-styling.md#lite-mode) for the 2× pixel budget and WebKit scene requirements.

Set `engine: "lite"` to request the compact renderer on any device. Chromium samples the live backdrop directly. Other browsers can use a nearby CSS gradient or background image. Pass a `sceneCanvas` or `sceneElement` for more complex scenes.

```ts
glassEffect(".toolbar", { engine: "lite", preset: "clear", theme: "auto", pill: true });
```

For static tint and highlights only, load `@tahoangphuc111/liquid-glass/lite.css`. The standalone stylesheet has no JavaScript to generate a displacement map or split RGB.

```css
@import "@tahoangphuc111/liquid-glass/lite.css";
```

```html
<button class="lg-surface" data-lg-lite data-lg-theme="auto" data-lg-variant="regular" data-lg-pill="true">
    Preview
</button>
```

#### Regular and Clear

For an ordinary surface, `glassEffect(element)` defaults to Regular when you omit a custom optical profile. The lower-level `createLiquidGlass` keeps its original defaults. Both APIs accept these SwiftUI-inspired presets.

| Preset | Blur | Highlight | Chromatic aberration |
| --- | ---: | ---: | ---: |
| `regular` (Regular) | 12 px | 0.5 | 0.25 |
| `clear` (Clear) | 0.75 px | 0.95 | 0.35 |

```ts
const toolbar = glassEffect(document.querySelector<HTMLElement>(".toolbar")!, {
    preset: "clear",
    theme: "auto",
    pill: true,
    interactive: true,
    sceneElement: document.querySelector<HTMLElement>(".backdrop"),
});
```

The highlights stay at the top and bottom as the pointer moves. WebGL 2 with a scene and WASM + SVG pick up color independently from the backdrop at each edge. Lite blends the rim with the refracted layer using a fixed CSS gradient and inset shadows. CSS fallback supplies a neutral rim. To tint either edge, set `--lg-rim-top-color` or `--lg-rim-bottom-color` on the surface. Omitted properties keep their built-in styles.

Use `blur: 1.5, chromaticAberration: false` on Clear for the quieter reference look. The default Clear preset deliberately adds color separation. See [styling and rendering limits](docs/advanced-and-styling.md#regular-and-clear-rims).

#### Bottom Navigation Switch (`createGlassSwitch`)

```ts
import { createGlassSwitch } from "@tahoangphuc111/liquid-glass";

const nav = document.querySelector<HTMLElement>("#bottom-nav")!;

const navSwitch = createGlassSwitch(nav, {
    defaultValue: "home",
    onChange(value, index) {
        console.log("Selected tab:", value, index);
    },
});
```

For a navigation element with `.lg-switch` or `role="tablist"`, you can also use `nav.glassEffect({ defaultValue: "home" })`.

### React

Wrap components with `<LiquidGlass>` or use `<LiquidGlassSwitch>`, `useLiquidGlass`, and `useGlassSwitch`:

```tsx
import { useState } from "react";
import { LiquidGlass, LiquidGlassSwitch } from "@tahoangphuc111/liquid-glass/react";

export function AppShell() {
    const [tab, setTab] = useState("home");

    return (
        <>
            <LiquidGlass
                surface="convex_squircle"
                interactive
                draggable="elastic"
                className="p-6 rounded-2xl"
            >
                <h2>Refracted Card</h2>
                <p>Content rendered inside liquid glass container.</p>
            </LiquidGlass>

            <LiquidGlassSwitch
                value={tab}
                onChange={(nextTab) => setTab(nextTab)}
                items={[
                    { value: "home", label: "Home" },
                    { value: "search", label: "Search" },
                    { value: "library", label: "Library" },
                ]}
            />
        </>
    );
}
```

Or using the hooks directly (`useLiquidGlass` / `useGlassSwitch`):

```tsx
import { useRef } from "react";
import { useLiquidGlass } from "@tahoangphuc111/liquid-glass/react";

export function CustomCard() {
    const ref = useRef<HTMLDivElement>(null);

    useLiquidGlass(ref, {
        surface: "convex_circle",
        pill: true,
        interactive: true,
    });

    return <div ref={ref} className="p-4">Pill button</div>;
}
```

### Next.js (App Router & Pages Router)

Use the `/next` entry for Client Components. In a Server Component, import `buildGlassCssStyle` or `LIQUID_GLASS_STYLES` from `@tahoangphuc111/liquid-glass/ssr`. For static styling in the root layout, import the stylesheet once.

```tsx
import "@tahoangphuc111/liquid-glass/styles.css";
```

Inside a Client Component (with `next/link` and `usePathname()`):

```tsx
"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
    LiquidGlassProvider,
    LiquidGlassSwitch,
} from "@tahoangphuc111/liquid-glass/next";

export function BottomNavShell({ children }: { children: React.ReactNode }) {
    const pathname = usePathname();

    return (
        <LiquidGlassProvider>
            {children}
            <LiquidGlassSwitch
                pathname={pathname}
                linkComponent={Link}
                items={[
                    { value: "home", href: "/", label: "Home", exact: true },
                    { value: "search", href: "/search", label: "Search" },
                    { value: "library", href: "/library", label: "Library" },
                ]}
            />
        </LiquidGlassProvider>
    );
}
```

### Vue 3

Register as a global plugin (`LiquidGlass`, `LiquidGlassSwitch`, `LiquidGlassProvider`) or import directly:

```vue
<script setup lang="ts">
import { ref } from "vue";
import { LiquidGlass, LiquidGlassSwitch } from "@tahoangphuc111/liquid-glass/vue";

const activeTab = ref("home");
</script>

<template>
    <LiquidGlass
        surface="convex_squircle"
        :interactive="true"
        draggable="elastic"
        class="glass-panel"
    >
        <span>Vue Liquid Glass Panel</span>
    </LiquidGlass>

    <LiquidGlassSwitch
        v-model="activeTab"
        :items="[
            { value: 'home', label: 'Home' },
            { value: 'search', label: 'Search' },
            { value: 'library', label: 'Library' },
        ]"
    />
</template>
```

Or with the composable:

```vue
<script setup lang="ts">
import { ref } from "vue";
import { useLiquidGlass } from "@tahoangphuc111/liquid-glass/vue";

const panelRef = ref<HTMLElement | null>(null);

useLiquidGlass(panelRef, {
    surface: "convex_squircle",
    thickness: 35,
});
</script>

<template>
    <div ref="panelRef" class="glass-box">Content</div>
</template>
```

## How It Works

1. **Chromium Desktop (`wasm-svg`)**: Calculates refraction displacement using a WebAssembly SIMD kernel and outputs dynamic displacement maps directly into SVG `feDisplacementMap` filters.
2. **Mobile and Safari (`webgl`)**: When full SVG refraction is unsupported, samples background DOM elements onto a canvas or offscreen buffer and applies real-time GLSL fragment shaders.
3. **Lite** uses a compact displacement map, separate RGB samples and fixed edge lighting on limited hardware or under sustained load.
4. **CSS** supplies static paint when requested, when accessibility settings require it or when the browser lacks a usable optical path.

## Configuration Options

These defaults apply to `createLiquidGlass` without a preset. Explicit options take precedence over preset values.

| Option | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `surface` | `"convex_squircle" \| "convex_circle" \| "linear" \| "lip" \| "concave"` | `"convex_squircle"` | Geometric refraction profile. |
| `engine` | `"auto" \| "wasm-svg" \| "webgl" \| "css" \| "lite"` | `"auto"` | Lite renders with a compact SVG displacement map. Use CSS for static paint. |
| `thickness` | `number` | `48` | Virtual lens thickness in pixels. |
| `bezel` | `number` | `14` | Width of the refraction boundary edge in pixels. |
| `scaleRatio` | `number` | `2.35` | Refraction displacement scale factor. |
| `ior` | `number` | `2.15` | Index of refraction. 1.0 is air, 1.33 is water, 1.5+ is glass. |
| `blur` | `number` | `2` | Gaussian blur radius applied behind the displacement filter. |
| `radius` | `number` | `18` | Corner radius override in pixels. Defaults to element border radius. |
| `pill` | `boolean` | `false` | Locks corners to full pill or circular shape. |
| `hollow` | `boolean` | `false` | Keeps inner area flat and limits refraction only to bezel edges. |
| `interactive` | `boolean` | `false` | Enables spring physics on cursor hover and click. |
| `draggable` | `boolean \| "elastic" \| "free"` | `false` | Enables micro-drag, droplet elastic drag, or free-position drag motion on interactive elements. |
| `coalesce` | `boolean` | `true` | Enables nearby liquid glass coalescence in WebGL mode. |
| `chromaticAberration` | `boolean \| number` | `false` | Enables RGB dispersion on WebGL, WASM + SVG and Lite. Lite defaults to 0.25 when the preset has no split. Explicit false or 0 disables it. |
| `highlight` | `number` | `0.62` (WebGL) / `0.44` (`buildGlassCssStyle`) | Specular rim highlight intensity. |
| `tintColor` | `string` | `undefined` | Overlay tint color in hex or rgb format. |
| `tintOpacity` | `number` | `0.07` (light) / `0.36` (dark) in WebGL | Opacity of the tint layer (0 to 1). |
| `sceneElement` | `HTMLElement` | `null` | Target DOM element to sample for WebGL refraction mode. |
| `onEngineChange` | `(engine: GlassEngine) => void` | `undefined` | Callback fired when engine resolves or falls back. |

## Development

```bash
# Install dependencies
npm install

# Start local interactive playground
npm run dev

# Run unit tests
npm test

# Rebuild the Rust WASM SIMD kernel and update src/core/wasm.ts (requires rustup + wasm32-unknown-unknown)
npm run build:wasm

# Build package
npm run build
```

## License

MIT
