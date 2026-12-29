# Styling & Performance

## CSS Classes, Automatic Styles, and Accessibility

Base styles are bundled directly in JS and automatically injected into `document.head` (or the target `ShadowRoot`) on first use of `glassEffect()`, `createLiquidGlass()`, `createGlassSwitch()`, `createGlassSlider()`, `initLiquidGlass()`, or framework components.

- **Cascade-safe**: Auto-injected `<style data-lg-styles="core">` is inserted before user stylesheets so custom CSS always wins.
- **Deduplicated**: If `@tahoangphuc111/liquid-glass/styles.css` is already imported, auto-injection detects `--lg-styles-loaded: 1` and skips creating a duplicate `<style>` tag.
- **CSP & Opt-out**: Pass `styleNonce` / `injectStyles: false`, set `<meta name="csp-nonce" content="...">`, or call `configureGlassStyles({ autoInject, nonce })`, `ensureGlassStyles(root?, options?)`, and `removeGlassStyles(root?)`.
- **SSR & Pure CSS**: Use `LIQUID_GLASS_STYLES` for server-rendered `<style>` tags or `buildGlassCssStyle(options)` / `glassEffect.css(options)` for inline CSS objects.
- **Accessibility**: Built-in support for `:focus-visible` (light & dark themes), `prefers-reduced-transparency: reduce`, `prefers-contrast: more`, `forced-colors: active` (Windows High Contrast), and `prefers-reduced-motion: reduce`.

`@tahoangphuc111/liquid-glass/styles.css` defines base classes for surfaces, switches, and sliders:

- `.lg-surface`: Base glass container (automatically receives `.lg-on`, `.lg-hollow`, and `.lg-interactive`).
- `.lg-switch`, `.lg-switch-track`, `.lg-switch-item`, `.lg-switch-glider`: Navigation switch container, background track, items, and sliding lens.
- `.lg-slider`, `.lg-slider-track`, `.lg-slider-fill`, `.lg-slider-thumb`: Range slider wrapper and glass thumb.

### Common CSS Overrides

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `--lg-radius` | `18px` | Element border radius when `pill` is `false` |
| `--lg-rim-width` | `0.75px` | Edge highlight thickness on CSS/SVG surfaces |
| `--lg-rim-opacity` | `1` (scaled by `highlight`) | Edge highlight opacity |
| `--lg-rim-top-color` | Automatic | Optional color over the upper highlight on Regular and Clear |
| `--lg-rim-bottom-color` | Automatic | Optional color over the lower highlight on Regular and Clear |
| `--lg-bg` | `rgba(255, 255, 255, 0.05)` (light) / `rgba(28, 28, 30, 0.34)` (dark) | Surface tint color on `wasm-svg` surfaces |
| `--lg-tint` | `rgba(255, 255, 255, 0.09)` (light) / `rgba(28, 28, 30, 0.42)` (dark) | Surface tint color on CSS / pre-hydration surfaces |
| `--lg-switch-ink` | `rgba(255, 255, 255, 0.72)` | Inactive switch item text and icon color |
| `--lg-switch-active-ink` | `#007aff` | Active text/icon tint inside the sliding lens |
| `--lg-slider-height` | `34px` | Slider height |
| `--lg-slider-thumb-w` / `--lg-slider-thumb-h` | `54px` / `32px` | Slider thumb dimensions |

### Regular and Clear rims

The two reflections follow the local backdrop at fixed angles. Pressing a control adds a faint glow at the press point. Hover leaves icon backgrounds clear. Keyboard focus stays visible, and reduced motion disables press scaling.

```css
.toolbar {
    --lg-rim-top-color: rgb(186 218 255 / 52%);
    --lg-rim-bottom-color: rgb(255 172 199 / 65%);
}
```

Remove either declaration to restore automatic rendering at that edge. The variables paint a thin gradient over the optical layer, so changing them does not rebuild the displacement map. For a fully manual rim, set the `highlight` option to zero and supply both colors. Use alpha to control each overlay's opacity. The built-in paint selectors use `:where()` so partial author styles can override individual properties. An explicit `--lg-filter` replaces the entire backdrop filter, including the SVG URL.

- **WebGL 2** samples the unwarped scene at the rim and refracts the transmitted image separately. On stretched, sharp edges the shader estimates the source footprint from the lens slope and output pixel size. It raises the mip level as the footprint grows. When the color rays overlap, it interpolates from three shared samples and fetches two outer samples. Wider splits retain three samples per ray. These counts cover the refracted edge only. Supply `sceneCanvas` or `sceneElement`. While no scene is ready, the surface uses CSS paint.
- **WASM + SVG** shares one bitmap across X, Y and highlight intensity. X uses alpha and Y uses grayscale to keep the two displacement axes independent under Display P3 conversion. Integer sampling can leave small steps on high-contrast edges at fractional zoom. If the bitmap fails to decode, the control keeps its CSS fallback.
- **Lite** uses a shared displacement map and RGB sampling. Its two fixed CSS highlights blend with the refracted layer. They accept the same rim color properties and skip the separate illumination map.
- **CSS** approximates blur, contrast, tint and edge lighting. It has no pixel displacement, automatic color sampling or RGB dispersion. Use `buildGlassCssStyle({ preset: "regular" })` to render a static version.

Run `npm run dev` to compare the presets and engines in the playground. The top and bottom color controls start unchecked. Each unchecked edge follows the current renderer.

---

## Scene Capture & Low-Level Exports

In `webgl` mode, elements sample a rasterized `<canvas>` of the background DOM. By default, controllers targeting the same `sceneElement` automatically share one capture canvas and observer via `acquireSharedSceneCapture(sourceElement, getQualityOptions?)` and clean it up once the last instance is destroyed.

Additional low-level exports from `@tahoangphuc111/liquid-glass`:
- `createSceneCaptureController` and `captureDomToCanvas`: standalone DOM-to-canvas snapshot helpers.
- `GlassWebglRenderer` and `parseCssColorToRgb`: direct WebGL renderer and CSS color parser.
- `checkIsChromium`, `canUseSvgGlass`, `canUseWebglRefraction`, `resolveGlassEngine`: environment and capability detection.
- [`preloadGlassWasm`](./sdks.md#wasm-displacement-maps), `initWasmSimdModule`, `getWasmDisplacementBmp`, `isWasmReady`, `onWasmReady`, `revokeBlobUrlSafely`: WASM module lifecycle and displacement cache helpers.

The library initializes WASM when it selects the SVG engine or receives a displacement-map request. Call `initWasmSimdModule()` to initialize it explicitly before querying its readiness.
- `qualityTier`, `isGlassDowngraded`, `qualityUpgrades`, `qualityDowngrades`, `applyQualityTier`, `recordJankFrame`, `downgradeLiquidGlass`: adaptive quality telemetry controls.

---

## Performance Tips

1. **Scope `sceneElement` or use `LiquidGlassProvider`**: Passing a specific container (instead of defaulting to `document.body`) limits DOM snapshots in WebGL mode to the region behind your glass UI.
2. **Keep `blur: 0` on navigation switches**: Switches default to `blur: 0` so underlying icons and labels remain sharp while refracting.
3. **Leave `pixelRatio` automatic on mobile**: WebGL surfaces adapt resolution during rapid drags and pause rendering when hidden or offscreen.
4. **Call `.destroy()` on manual instances**: Destroying controllers frees pooled SVG filters, `Image` preloads, shared observers, and scene capture leases.


### Lite mode

Lite computes one quadrant of a displacement map in JavaScript and mirrors it across both axes. Straight edges reuse the curvature of the first sample in each row. Identical interior rows are copied in blocks. Alpha encodes horizontal travel and grayscale encodes vertical travel for color-managed displays. Matching shapes on the same rendering path share one bitmap across themes and strengths. Identical ray scales also share an SVG filter. Lite resolves consecutive optical edits once before painting. When all users of a filter change strength together, Lite updates the ray scales in place. Independent edits split the filter while keeping the shared bitmap.

For a direct backdrop with integer dimensions between 8 and 512 CSS pixels per side and at most 32,768 CSS pixels in area, Lite uses one displacement sample per CSS pixel. At exactly 2× display density it can use one sample per physical pixel, including half-pixel CSS dimensions. One shared resolution listener updates eligible maps when a window moves between 1× and 2× displays, even when the CSS dimensions stay the same. The library shares up to 2 MiB of these 2× bitmap pixels across active shapes. Additional shapes use 1× maps. The raw pixel payload per geometry is at most 512 KiB at 2× or 128 KiB at 1×. Sizes that do not align to that grid, larger dimensions and canvas scenes use a smaller map capped at 8,192 samples (32 KiB).

The controller also checks density on pointer down, `setDragOffset()` and `refresh()` for browsers that omit the resolution event. There is no idle polling. On direct 2× maps Lite separates the three color channels before displacement. Other maps separate them after displacement. Both paths preserve the alpha and grayscale axes of the lens.

The split defaults to 0.35 on Clear and 0.25 when a preset has no split. An explicit `chromaticAberration: false` or `0` keeps the single-ray path. The blur radius is capped at 1.25 CSS pixels. Fixed edge highlights follow the rounded outline. Lite uses a common rounded lens for custom profiles and skips coalescence and pointer tilt. Explicit Lite and constrained devices track the pointer directly. On Chromium, these free-drag controls retain press lighting at a fixed scale so the compositor can reuse the same pixel grid while the pointer moves. Reduced motion skips velocity tracking and release momentum. High contrast, forced colors and reduced transparency keep priority.

Chromium applies the filter to the live backdrop. Moving a surface needs no JavaScript scene capture or map rebuild. Other browsers can take a `sceneCanvas` or `sceneElement`. Images and canvases are cropped directly. DOM sources use the shared capture service. With no supplied scene, Lite checks up to four ancestors for a CSS gradient or background image. It stops at another glass surface or a painted base. This automatic path covers the background layer only. Supply a scene for overlapping content, complex background positioning or moving layers.

Lite measures all pending visible crops before drawing them. Spring-driven crops share a microtask after the frame's position updates so the scene follows the glass in the same frame. Lite shares source bounds and styles, reuses the crop dimensions while dragging, skips identical crops during scrolling and pauses offscreen layers. Each cropped canvas holds at most 32,768 pixels. This budget excludes the source, DOM capture and browser compositing.

On the canvas path, including WebKit, Lite smooths the refracted image and recovers local contrast using two blur levels (`soft + 1.25 × (soft − haze)`). A shared mask of up to 2,048 samples uses cubic Hermite interpolation across the inner edge of the bezel. The transition extends at most two CSS pixels beyond the lens depth. CSS highlights and foreground controls stay outside this filter.

Call `refreshMotion()` when moving a scene-backed surface with your own transform. The built-in drag handler does this automatically. Call `refreshMotion(true)` after drawing a new frame to an external canvas. Call `refresh()` after changing a CSS background. Without a live backdrop or usable scene, the surface keeps static paint.

Set `engine: "lite"` on a surface or in provider defaults to opt in. Open the playground with `?engine=lite` to start in Lite. The runtime selects Lite automatically under the following conditions. An explicit `engine: "css"` keeps CSS rendering.

- The browser reports at most 2 GB of memory, one logical CPU, or at most two logical CPUs together with at most 4 GB of memory.
- The browser exposes neither WebAssembly nor WebGL contexts.
- The root element has the `low-end-device` class.
- The renderer detects six more slow frames within a second at its lowest optical quality tier, T2.
- On Chromium, an interactive Regular or Clear button, link or button role with a round or pill shape and `draggable: "free"` uses Lite optics in `auto` mode. This selection is local to that control. On standard hardware, it retains spring motion and release momentum unless reduced motion is requested. Select `engine: "wasm-svg"` to request the full SVG filter instead.
- Outside Chromium, the same automatic free-drag controls use Lite with a direct image or a supported ancestor background. For canvas or DOM scenes, they can use WebGL when a slot is free. If the pool is full, a slot is evicted or a context fails, the controller uses the scene with Lite when a 2D context is available. Call `refresh()` to retry WebGL after recovery. `setSceneCanvas()` reevaluates the scene when switching between an image and a canvas.

Missing CPU or memory estimates alone do not force Lite. After a temporary overload, the library retries the previous renderer after at least 10 seconds without a detected slow frame. Repeated overload increases the delay up to 30 seconds. The library can observe long animation frames in supported browsers and otherwise samples active animation intervals and WebGL update time. This is a best-effort estimate of load.

Use `--lg-tint`, `--lg-rim-top-color` and `--lg-rim-bottom-color` for custom paint. A custom `--lg-filter` overrides the runtime backdrop filter. The standalone [Lite stylesheet](../README.md#lite-mode) provides static tint and highlights only.

### Rendering on devices with limited memory

When WebGL remains active and the browser reports 4 GB of RAM or less, or omits the estimate, managed surfaces share two active WebGL slots. Additional surfaces use the CSS fallback unless eligible for Lite. Each WebGL drawing buffer is limited to 1,048,576 pixels. Background captures and scene uploads fit within 1024 × 1024 pixels, including explicit `pixelRatio` requests. The optical transfer cache has an 8 MiB global budget and the displacement bitmap cache has a 4 MiB eviction target.

Automatic WebGL resolution follows the surface radius. Square surfaces render at 0.125× CSS resolution. Rounded surfaces use the display pixel ratio clamped to 2×–3× (or 1×–1.5× on devices with 4 GB RAM or less, or 2 CPU cores or fewer). Set `pixelRatio` to override the automatic scale within the device's pixel budget. Background imagery is sized independently of the curved outline.
