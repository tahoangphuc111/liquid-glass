import { checkTransfer } from "./smoke-transfer.mjs";
import { checkWorker } from "./smoke-worker.mjs";
import { checkOpacityGroups, checkSceneAssets, checkSvgOpacity, checkTextRows } from "./smoke-assets.mjs";
import { checkScopes, checkTouch } from "./smoke-scopes.mjs";
import { launchChrome } from "./browser.mjs";
import { webkit } from "playwright-core";
import {
    build
} from "esbuild";
import {
    compile
} from "svelte/compiler";
import assert from "node:assert/strict";

export async function smoke(location, lib, useWebkit = false) {
    const component = compile(`<script>
  import {liquidGlass, glassSlider, glassSwitch} from "${lib}/svelte";
  let radius = $state(11);
</script>
<button id="ss" use:liquidGlass={{radius,engine:"css"}} onclick={()=>radius=28}>Svelte</button>
<nav use:glassSwitch={{engine:"css"}}><button data-value="a">A</button><button data-value="b">B</button></nav>
<input type="range" use:glassSlider={{engine:"css"}} />`, {
        filename: 'Card.svelte',
        generate: 'client'
    }).js.code;
    const prelude = `import {mount,unmount,flushSync} from "svelte";
import Alpine from "alpinejs";
import {liquidGlassPlugin} from "${lib}/alpine";
import * as api from "${lib}";
import { createApp, h, reactive, withDirectives } from "vue";
import { vLiquidGlass, vGlassSlider, vGlassSwitch } from "${lib}/vue";
import { acquireSharedSceneCapture } from "${lib}/capture";
const options = reactive({engine: "css", radius: 9});
const vue = createApp({
    render: () => [
        withDirectives(h("button", { id: "vs", onClick: () => options.radius = 34 }, "Vue"), [[vLiquidGlass, options]]),
        withDirectives(h("nav", [h("button", "One"), h("button", "Two")]), [[vGlassSwitch, options]]),
        withDirectives(h("input", {type: "range"}), [[vGlassSlider, options]]),
    ],
});
vue.mount("#vue");
import Component from './Card.svelte';
const target = document.querySelector("#svelte");
const app=mount(Component,{target});
flushSync();
Alpine.plugin(liquidGlassPlugin);
Alpine.start();
window.demo={api,acquireSharedSceneCapture,unmount:()=>{vue.unmount(); return unmount(app);}};`;
    const bundle = (await build({
        stdin: {
            contents: prelude,
            resolveDir: location
        },
        define: {
            "process.env.NODE_ENV": '"production"',
            __VUE_OPTIONS_API__: "true",
            __VUE_PROD_DEVTOOLS__: "false",
            __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false",
        },
        write: false,
        bundle: true,
        plugins: [{
            name: "svelte",
            setup(b) {
                b.onResolve({
                    filter: /Card.svelte$/
                }, () => ({
                    path: "Card",
                    namespace: "inline"
                }));
                b.onLoad({
                    filter: /.*/,
                    namespace: "inline"
                }, () => ({
                    contents: component,
                    resolveDir: location
                }));
            }
        }]
    })).outputFiles[0].text;
    const browser = useWebkit ? await webkit.launch() : await launchChrome();
    try {
        const page = await browser.newPage({
            viewport: {
                width: 1280,
                height: 850
            }
        });
        const errors = [];
        page.on('pageerror', e => errors.push(String(e)));
        page.on('console', e => {
            if (e.type() === "error") errors.push(e.text())
        });
        await page.setContent(`<!doctype html><section id="vue"></section><main id="svelte"></main><section id="alpine" x-data="{v:5}">
 <button id="as" x-glass="{engine:'css',radius:v}" @click="v=23">Alpine</button>
 <input type="range" x-glass-slider="{engine:'css'}"/>
 <nav x-glass-switch="{engine:'css'}"><button>A</button><button>B</button></nav>
 </section><div id="canvas" style="width:200px;height:120px;background:linear-gradient(red,blue)"></div>`);
        await page.addScriptTag({
            content: bundle
        });
        console.log(browser.browserType().name(), browser.version());
        const state = () => page.evaluate(() => [...['as', 'ss', 'vs'].map(id => document.getElementById(id).style.getPropertyValue('--lg-radius')),
            document.querySelectorAll('.lg-slider').length, document.querySelectorAll('.lg-switch').length
        ]);

        assert.deepEqual(await state(), ['5px', '11px', '9px', 3, 3]);
        await page.click('#as');
        await page.click('#ss');
        await page.click('#vs');
        assert.deepEqual(await state(), ['23px', '28px', '34px', 3, 3]);
        for (const root of ['svelte', 'vue', 'alpine']) {
            const choice = page.locator('#' + root + ' nav button').last();
            await choice.click();
            await page.waitForFunction(el => el.getAttribute("aria-selected") === "true", await choice.elementHandle(), { timeout: 2000 });
        }
        await page.evaluate(async () => {
            await demo.unmount();
            document.querySelector('#alpine').remove()
        });
        assert.equal(await page.locator('#svelte > *').count(), 0);
        assert.equal(await page.locator('#vue > *').count(), 0);
        const capture = await page.evaluate(async () => {
            const source = document.getElementById("canvas");
            const first = demo.api.acquireSharedSceneCapture(source, () => 1);
            const second = demo.acquireSharedSceneCapture(source, () => 2);
            const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
            await frame();
            const shared = first.canvas === second.canvas;
            const canvas = first.canvas;
            const width = canvas.width;
            const context = canvas.getContext("2d");
            const top = Array.from(context.getImageData(20, 10, 1, 1).data);
            const bottom = Array.from(context.getImageData(20, canvas.height - 10, 1, 1).data);
            const widths = [];
            const watch = frame => widths.push(frame.width);
            const off = demo.api.subscribeSceneCanvas(canvas, watch);
            demo.api.subscribeSceneCanvas(canvas, watch);
            off();
            off();
            second.destroy();
            await frame();
            const resized = first.canvas.width;
            first.destroy();
            const detached = demo.api.subscribeSceneCanvas(canvas, watch) === null;
            return { shared, width, widths, detached, resized, released: canvas.width, top, bottom };
        });
        assert.equal(capture.shared, true);
        assert.equal(capture.detached, true);
        assert.deepEqual(capture.widths, [200]);
        assert.deepEqual([capture.width, capture.resized, capture.released], [400, 200, 0]);
        assert.ok(capture.top[0] > capture.top[2] && capture.bottom[2] > capture.bottom[0], JSON.stringify(capture));
        const info = await page.evaluate(async () => {
            const {
                api
            } = demo;
            const frames = async () => {
                for (let i = 0; i < 5; i++) await new Promise(r => requestAnimationFrame(r))
            };
            const item = document.body.appendChild(document.createElement('div'));
            item.style.cssText = 'width:105px;height:48px;position:absolute;top:12px;left:24px;';
            const scene = document.getElementById('canvas');
            const render = [];
            const glass = api.createLiquidGlass(item, {
                engine: 'css',
                sceneElement: scene,
                preset: "regular"
            });
            for (const engine of ['lite', 'wasm-svg', 'webgl', 'css']) {
                glass.update({
                    engine
                });
                await frames();
                const canvas = item.querySelector('canvas');
                const gl = canvas?.getContext('webgl2');
                if (gl) {
                    const viewport = gl.getParameter(gl.VIEWPORT);
                    if (viewport[2] !== gl.drawingBufferWidth || viewport[3] !== gl.drawingBufferHeight) {
                        throw Error("viewport does not match drawing buffer");
                    }
                }
                render.push({
                    engine: glass.engine,
                    width: canvas?.width,
                    error: gl?.getError(),
                    html: item.dataset.lgEngine,
                    stats: api.getGlassDiagnostics()
                });
            }
            glass.destroy();
            item.remove();
            api.destroyLiquidGlass();
            await frames();
            return {
                render,
                stats: api.getGlassDiagnostics(),
                surfaces: document.querySelectorAll('[data-lg-surface]').length
            };
        });

        // SVG backdrop filters are Chromium-only. Other engines use WebGL with a scene.
        assert.deepEqual(info.render.map(r => r.engine), ['lite', useWebkit ? 'webgl' : 'wasm-svg', 'webgl', 'css']);
        assert.deepEqual(info.render.map(r => r.html), info.render.map(r => r.engine));
        assert.equal(info.render[2].error, 0);
        assert.ok(info.render[2].width > 0);
        if (useWebkit) {
            assert.equal(info.render[1].error, 0);
            assert.equal(info.render[1].stats.svg.reservedPixels, 0);
        } else {
            assert.ok(info.render[1].stats.displacement.bytes > 0);
            assert.ok(info.render[1].stats.svg.reservedPixels > 0);
        }
        assert.equal(info.stats.svg.reservedPixels, 0);
        assert.equal(info.stats.svg.evictablePixels, 0);
        assert.equal(info.stats.webgl.activeCount, 0);
        assert.equal(info.stats.webgl.standbyCount, 0);
        assert.equal(info.stats.glass.activeElements, 0);
        assert.equal(info.stats.glass.activeBlobUrls, 0);
        assert.equal(info.stats.displacement.bytes, 0);
        console.log('Svelte, Alpine, Vue, shared capture pixels, renderer transitions and disposal OK');
        assert.equal(info.stats.glass.liveFilters, 0);
        assert.equal(info.surfaces, 0);
        await checkScopes(page, useWebkit);
        await checkSceneAssets(page);
        await checkOpacityGroups(page);
        await checkSvgOpacity(page);
        await checkTextRows(page);
        await checkTransfer(page);
        await checkWorker(page, location, lib);
        await checkTouch(browser, bundle);
        assert.deepEqual(errors, []);
    } finally {
        await browser.close()
    }
}
