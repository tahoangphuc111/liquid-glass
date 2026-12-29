# Documentation

`@tahoangphuc111/liquid-glass` adds glass refraction and interactive liquid surfaces for Vanilla JS, React, Next.js, Vue 3, Svelte and Alpine.

Automatic selection considers hardware limits, accessibility preferences and the available scene. Supported Chromium browsers can use WASM SIMD with SVG filters. WebGL samples scenes from a canvas or DOM source. Lite keeps compact optics on constrained devices. CSS provides static paint.

## Install

```bash
npm install @tahoangphuc111/liquid-glass
```

Base CSS is bundled and auto-injected on first use (deduplicated automatically if `@tahoangphuc111/liquid-glass/styles.css` is already loaded). For SSR zero-FOUC or strict CSP without inline `<style>`, you can still import the static stylesheet once in your app entry or root layout:

```ts
import "@tahoangphuc111/liquid-glass/styles.css";
```

## Entry Points

| Import Path | Includes |
| :--- | :--- |
| `@tahoangphuc111/liquid-glass` | Core functions (`createLiquidGlass`, `glassEffect`, `createGlassSwitch`, `createGlassSlider`), batch engine, and helpers |
| `@tahoangphuc111/liquid-glass/react` | `LiquidGlass`, `LiquidGlassSwitch`, `LiquidGlassProvider`, `useLiquidGlass`, `useGlassSwitch` |
| `@tahoangphuc111/liquid-glass/next` | Next.js `"use client"` wrappers and route-aware `LiquidGlassSwitch` |
| `@tahoangphuc111/liquid-glass/vue` | `LiquidGlassPlugin`, components, provider, composables and directives |
| `@tahoangphuc111/liquid-glass/svelte` | Actions for surfaces, switches and sliders |
| `@tahoangphuc111/liquid-glass/alpine` | Plugin for `x-glass`, `x-glass-switch` and `x-glass-slider` |
| `@tahoangphuc111/liquid-glass/ssr` | Static style generation and configuration |
| `@tahoangphuc111/liquid-glass/capture` | Shared leases, standalone capture, canvas notifications and per-source stats |
| `@tahoangphuc111/liquid-glass/wasm` | [Worker-friendly map generation, async preload and cache stats](./sdks.md#wasm-displacement-maps) |
| `@tahoangphuc111/liquid-glass/diagnostics` | Quality subscriptions and resource statistics |
| `@tahoangphuc111/liquid-glass/motion` | Damped springs and momentum |
| `@tahoangphuc111/liquid-glass/optics` | Refraction, dispersion and optical tables |
| `@tahoangphuc111/liquid-glass/color` | CSS parsing, luminance and contrast |
| `@tahoangphuc111/liquid-glass/lite.css` | Lite rules, also included in the full stylesheet |
| `@tahoangphuc111/liquid-glass/styles.css` | Base surface, rim highlight, slider, and switch styles |

## Guides

- [SDKs and focused imports](./sdks.md) covers actions, directives, SSR, capture, WASM and diagnostics.
- [Vanilla JS & Core API](./vanilla-api.md): Core functions, controls, batch initialization, and configuration options.
- [React, Next.js, and Vue 3](./frameworks.md): Framework components, hooks, composables, and scene providers.
- [Styling & Performance](./advanced-and-styling.md): CSS variables, scene capture sharing, capability checks, and tuning tips.
- [Changelog](../CHANGELOG.md): Release history.
