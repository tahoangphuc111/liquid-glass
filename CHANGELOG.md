# Changelog

All notable changes to `@tahoangphuc111/liquid-glass` are documented in this file.

## [0.7.0] - 2026-12-29

### Added
- **Lite renderer & standalone stylesheet**: Added `"lite"` engine mode (`engine: "lite"`, `shouldUseLiteGlass`) and `@tahoangphuc111/liquid-glass/lite.css` (also bundled into `dist/styles.css` and `LIQUID_GLASS_STYLES`), reusing compact displacement maps with RGB dispersion and fixed top/bottom edge highlights.
- **Regular & Clear presets and material kernel**: Added `"regular"` and `"clear"` presets (`variant`, `dark`, and `highlight` config fields), the 8-bit 3-plane material displacement path in `wasm/src/material.rs` and `src/core/material*.ts`, and updated `LiquidGlassStats["qualityTier"]` to include `"Lite"`.
- **New subpath SDK exports**: Added `./svelte` (actions), `./alpine` (`liquidGlassPlugin`), `./ssr` (styles and config), `./capture` (shared leases, `subscribeSceneCanvas`, `getSharedSceneCaptureStats`, `resolveCaptureDimensions`), `./wasm` (`preloadGlassWasm`, `createDisplacementMap` for browsers/Web Workers/Node), `./diagnostics` (`getGlassDiagnostics`, `onQualityTierChange`), `./motion`, `./optics`, and `./color`, plus Vue directives (`vLiquidGlass`, `vGlassSwitch`, `vGlassSlider`) registered by `LiquidGlassPlugin` (documented in `docs/sdks.md`).
- **Root & diagnostic helpers**: Exported `preloadGlassWasm`, `shouldUseLiteGlass`, `subscribeSceneCanvas`, `getSharedSceneCaptureStats`, `resolveCaptureDimensions`, `getGlassDiagnostics`, `onQualityTierChange`, `srgbChannelToLinear`, `linearSrgbToSrgbChannel`, `resolveGlassMedium`, `buildSeparableGaussianKernel`, `stepSpringInPlace`, `quantizeSpringDtSeconds`, and opt-in `validateUpload` on `GlassWebglRenderer.setSceneCanvas`.

### Changed
- Made `"apple_liquid"` and `"apple_clear"` non-enumerable compatibility aliases for `GLASS_PRESETS.regular` and `GLASS_PRESETS.clear` (`bezel: 20`, `blur: 12` / `0.75`, `highlight: 0.5` / `0.95`, `chromaticAberration: 0.25` / `0.35`).
- Updated `tsup.config.ts` to build all new subpath entries, emit `dist/lite.css`, append Lite styles to `dist/styles.css`, and configure `treeshake.moduleSideEffects` for generated split chunks.
- Tightened `data-lg-*` numeric/pixel and `lightTilt` attribute parsing in `src/core/config.ts`.
- **Performance & memory**: Replaced linear WASM callback queue removals with set-based tracking, negotiated shared scene-capture quality once per frame, cached parsed CSS layer lists, batched inline CSS restoration snapshots, cached bounded peak displacement bases, added spatial coalescence early exit and targeted invalidation, tracked WebGL standby slots in LRU order, and optimized repeating gradient tiles/ramps, visible text-row layout, and Rust SIMD vertical/material map generation.

### Fixed
- **Scene capture & compositing**: Guarded re-entrant lease initialization, cross-document/iframe clock switching, stale frame delivery, failed animation-frame reschedules, stale SVG/image assets, clipped opacity group compositing, and repeating linear/radial/conic gradients beyond 96 cycles.
- **SVG, WASM & WebGL lifecycle**: Reserved the larger of old and pending areas during SVG resizes, dropped late decodes after ownership changes, capped idle blob URLs, scoped SVG filters per root, isolated WASM init generations with explicit retry via `preloadGlassWasm()`, and cleaned up WebGL pool/renderer and observer state after failed init or re-entrant callbacks.
- **Coalescence, controls & CSS**: Invalidated coalescence caches on silent moves, nested layout reads, and neighbor removals while keeping ancestor/descendant exclusion; hardened group mutation watching, CSSOM rollback ownership, and switch/slider option indexing and teardown.
- **Frameworks & motion**: Hardened React/Next/Vue ref retargeting and concurrent/uncommitted render handling, migrated Next.js `LiquidGlassSwitch` history tracking to `useSyncExternalStore` with normalized URL origins, preserved pending directive updates across throwing callbacks, and retained spring timestep remainders.

## [0.6.1] - 2026-12-07

### Added
- Built-in stylesheet auto-injection (`ensureGlassStyles`, `configureGlassStyles`, `removeGlassStyles`, `LIQUID_GLASS_STYLES`, `buildGlassCssStyle`) with CSP nonce and Shadow DOM support, plus inline `css`/`style`/`className` overrides in `glassEffect`.
- `sceneRef` prop on Vue `LiquidGlassProvider`, `refreshMotion` optional method on `LiquidGlassInstance`, and full type/helper re-export parity (`requestDeviceTiltPermission`, `GlassRefractionDirection`, `GlassSwitchOrientation`, `LiquidGlassSwitchLayerOptions`, `LiquidGlassInstance`) across React, Next.js, and Vue adapters.

### Fixed
- **WebGL & Rendering**: Fixed `OpticalTransferCache` FBO re-attachment after eviction/invalidation, HiDPI Canvas 2D `box-shadow` scaling, cross-origin/tainted scene capture safety, WebGL interior vibrancy uniform sync, odd-pixel normal seams, high-sharpness blur FBO sizing, CSS Color 4 / gradient / object-position / ancestor backdrop capture, `spring.ts` coordinator re-entrancy & burst jank detection, `coalescence.ts` incremental drift & double-buffer aliasing, and SVG `<filter>` cache reconnection / preload abort handling.
- **Core, Styles & `glassEffect`**: Fixed `data-lg-preset` override precedence, `injectStyles: false` / nonce / Shadow DOM isolation on `wasm-svg`, WebGL `ResizeObserver` ordering & cleanup, SVG fallback recovery after shrinking, `--lg-radius` preservation, hardware `minQualityTier` floor, declarative `data-lg-*` restoration on `destroy()`, `glassEffect` TypeScript overloads and style override ordering, `forced-colors: active` handling, `lightTilt` SSR angle parity, cross-realm (`iframe`) support, and numeric bounds clamping.
- **Widgets & Custom Elements**: Fixed empty-anchor `rAF` loops, mid-drag state/keyboard transitions, post-drag click suppression, WAI-ARIA role/attribute compliance, Shadow DOM `form.reset()` in sliders, valueless HTML boolean attributes, `<liquid-glass>` default display styling without clobbering author classes or `[hidden]`, and custom element tag validation.
- **React, Next.js & Vue 3**: Preserved core runtime DOM classes across dynamic `className`/`:class` updates, emitted `"use client";` on React split chunks with exact source map line shifting, fixed uncontrolled Vue slider value reset, Vue slider `inheritAttrs` & `$attrs` routing, controlled state resync on rejected updates, forwarded ref callback stability, Vue `flush: "post"` watchers & nested reactive mutations, `LiquidGlassProvider` defaults merging, and Next.js route hydration/history guards.
- **WASM & Tooling**: Reset decoded flags on revoked displacement blob URLs, prevented `wasmReadyCallbacks` leaks on permanent failure, added async reset epoch guards, made `scripts/build-wasm.mjs` deterministic/non-mutating in `--check` mode, aligned Vitest/tsup CSS compaction, and updated playground & API documentation.

## [0.6.0] - 2026-12-05

### Added
- `buildDuffyOpticalLut` export for Duffy-regularized optical lookup tables with improved outer-rim interpolation accuracy.
- Lazy separable Gaussian blur pyramid and variance-exact maximum-entropy kernels in WebGL for smooth multi-scale blur and hollow interior rendering.
- Two-row Duffy WebGL optical LUTs, Degree-7 13-tap and 5-tap Stroud Gaussian cubature, and permutation-invariant multi-body coalescence junctions.

### Changed
- Optimized WASM SIMD displacement map generation with scale-invariant refraction caching, Duffy-regularized tables, monotonic corner arc sweeps, and wide SIMD directional maps.
- Improved WebGL optical transfer rim packing, SVG filter sharing across blur levels, shared spring `requestAnimationFrame` batching, and telemetry bounce-back cooldown backoff.
- Accelerated DOM scene capture, CSS Color 4 parsing, bracketed secant text wrapping, and two-phase spatial coalescence queries.

### Fixed
- Guarded prototype color keys and `color-mix` syntax in CSS color parsing, restored pre-existing `aria-orientation` on switch destroy, and ignored non-visual ARIA/tabindex mutations during scene capture.

## [0.5.0] - 2026-11-25

### Added
- `sharpness` option (`0` to `1`, auto-enabled when `blur <= 0`) for up to `4x` WebGL supersampling, `4096px` scene capture, and HiDPI WASM displacement maps.
- Optical & physics helpers exported from `src/index.ts` (Sellmeier dispersion, Beer-Lambert transmittance, thin-film interference, Young-Laplace / Derjaguin coalescence, and Rayleigh dissipation).

### Changed
- Refined glass edge highlights, dark hairline border, 3D bevel depth, and elevation shadows across CSS, WASM-SVG, WebGL, and switches.
- Optimized chromatic aberration in WebGL and WASM-SVG to reduce GPU texture fetches, SVG filter DOM/Skia rebuilds, and thermal throttling.

## [0.4.0] - 2026-11-22

### Added
- 10 material presets (`preset`), `concave` surface, `cornerStyle` (`"squircle"`), and `theme` (`"auto" | "light" | "dark"`).
- Adaptive & directional refraction (`adaptiveRefraction`, `refractionDirection`, `saturation`, `abbeNumber`).
- Free dragging (`draggable: "free"`, `dragBounds`) and dynamic lighting tilt (`lightTilt`, `requestDeviceTiltPermission`).
- `LiquidGlassSlider` / `useGlassSlider` for React, Next.js, and Vue 3, vertical orientation for sliders & switches, and `<liquid-glass>` custom element.
- Shared WebGL scene capture (`acquireSharedSceneCapture`) and documentation under `docs/`.

### Changed
- Refined smooth edge highlights, light/dark glass & switch themes, and press-to-reveal switch glider highlights.
- Major CPU/GPU/memory optimizations across WASM SIMD, WebGL, spring physics, coalescence, and scene capture.

### Fixed
- Fixed SVG chromatic aberration darkening and async filter/coalescence/WebGL edge cases.

## [0.3.1] - 2026-11-16

### Added
- Automatic element detection in `glassEffect` for sliders (`<input type="range">`), switches (`.lg-switch` / `[role="tablist"]`), and interactive buttons.
- Next.js pathname synchronization (`resolveSwitchValueForPathname` and history change tracking) in `@tahoangphuc111/liquid-glass/next`.
- Expanded tests across switch behavior, WebGL features, coalescence, and React/Next/Vue wrappers.

### Changed
- Improved switch drag inertia, label highlight synchronization, and framework option updates.

## [0.3.0] - 2026-11-15

### Added
- `createGlassSwitch`, `LiquidGlassSwitch`, `useGlassSwitch`, and `@tahoangphuc111/liquid-glass/next`.
- WebGL glass coalescence (`coalesce`), optical transfer caching, and WebGL pooling.

## [0.2.1] - 2026-11-14

### Changed
- Added JS optical LUT precomputation and expanded WASM SIMD displacement map generation.

## [0.2.0] - 2026-11-14

### Changed
- Updated package exports and build pipeline.

## [0.1.1] - 2026-11-14

### Changed
- Optimized CSS gradient/border-radius parsing in scene capture and cached border-radius lookups.

## [0.1.0] - 2026-11-14

### Added
- Initial release with WASM SIMD SVG displacement filters, WebGL scene-capture refraction, CSS fallback, `createLiquidGlass`, `createGlassSlider`, `glassEffect`, `initLiquidGlass`, and React + Vue 3 wrappers.
