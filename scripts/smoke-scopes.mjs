import assert from "node:assert/strict";

export async function checkScopes(page, useWebkit) {
    const results = await page.evaluate(async useWebkit => {
        const { api } = demo;
        const frame = document.createElement("iframe");
        frame.width = "480";
        frame.height = "240";
        document.body.prepend(frame);
        const child = frame.contentDocument;
        // Chrome keeps the sheet identity when CSSOM rules change.
        const marker = ":root { --lg-styles-loaded: 1 }";
        const adopted = new frame.contentWindow.CSSStyleSheet();
        adopted.replaceSync(marker);
        child.adoptedStyleSheets = [adopted];
        if (api.ensureGlassStyles(child)) throw Error("duplicate with adopted marker");
        adopted.replaceSync(".unrelated { color: red }");
        if (!api.ensureGlassStyles(child)) throw Error("missed replaceSync");
        api.removeGlassStyles(child);
        child.adoptedStyleSheets = [];
        const style = child.head.appendChild(child.createElement("style"));
        style.textContent = marker;
        if (api.ensureGlassStyles(child)) throw Error("duplicate with static marker");
        style.sheet.deleteRule(0);
        if (!api.ensureGlassStyles(child)) throw Error("missed deleteRule");
        api.removeGlassStyles(child);
        style.remove();

        const host = document.body.appendChild(document.createElement("section"));
        const shadow = host.attachShadow({ mode: "open" });
        const roots = [document, child, shadow];
        const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
        const pixel = canvas => Array.from(canvas.getContext("2d").getImageData(12, 12, 1, 1).data);
        const image = child.createElement("canvas");
        image.width = 100;
        image.height = 60;
        const ctx = image.getContext("2d");
        ctx.fillStyle = "#2060ee";
        ctx.fillRect(0, 0, 100, 60);
        child.body.append(image);
        const lease = api.acquireSharedSceneCapture(image, () => 1);
        // A child window's first RAF may run after the parent's callback.
        for (let i = 0; i < 30 && !lease.canvas; i++) await nextFrame();
        const borrowed = lease.canvas;
        if (!borrowed) throw Error("iframe capture timed out");
        const color = pixel(borrowed);
        let deliveries = 0;
        const stop = api.subscribeSceneCanvas(borrowed, () => deliveries++);
        document.body.append(image);
        ctx.fillStyle = "#009944";
        ctx.fillRect(0, 0, 100, 60);
        lease.scheduleCapture();
        for (let i = 0; i < 30 && !deliveries; i++) await nextFrame();
        if (!deliveries || borrowed !== lease.canvas || borrowed.ownerDocument !== document) {
            throw Error("lost canvas subscription during adoption");
        }
        const afterMove = pixel(borrowed);
        stop();
        lease.destroy();
        image.remove();

        const card = document.body.appendChild(document.createElement("div"));
        card.style.cssText = "padding-left: 2px; color: red; --host: old";
        const overrides = api.glassEffect(card, { engine: "css", css: { padding: 11, paddingLeft: 12 } });
        overrides.update({ css: { paddingLeft: 15, padding: 7, color: "blue" } });
        overrides.refresh();
        if (card.style.paddingLeft !== "7px") throw Error("incorrect CSS declaration order");
        card.style.setProperty("color", "green", "important");
        card.style.paddingTop = "15px";
        card.style.removeProperty("--host");
        overrides.destroy();
        if (card.style.paddingLeft !== "2px" || card.style.paddingTop !== "15px" || card.style.paddingRight ||
            card.style.getPropertyPriority("color") !== "important" || card.style.color !== "green" ||
            card.style.getPropertyValue("--host")) throw Error("lost external edits: " + card.style.cssText);
        card.remove();

        if (!useWebkit) {
            const panel = document.body.appendChild(document.createElement("section"));
            const nested = panel.appendChild(document.createElement("div"));
            panel.style.cssText = "width:240px;height:72px";
            nested.style.cssText = "width:120px;height:48px";
            const config = api.resolveGlassConfig({ engine: "wasm-svg", alwaysOn: true });
            const painted = el => el.classList.contains("lg-on") && /url\(/.test(el.style.getPropertyValue("--lg-filter"));
            const waitForPaint = async el => {
                for (let i = 0; i < 90 && !painted(el); i++) await nextFrame();
                if (!painted(el)) throw Error("Expected active SVG filter: " + el.outerHTML.slice(0, 300));
            };
            api.registerManagedElement(nested, config);
            await waitForPaint(nested);
            api.registerManagedElement(panel, config);
            await waitForPaint(panel);
            if (painted(nested)) throw Error("Double-painted nested filters");
            api.unregisterManagedElement(panel);
            await waitForPaint(nested);
            api.unregisterManagedElement(nested);
            panel.remove();

            // CSSOM writes invoke custom-element reactions synchronously in Chrome.
            customElements.define("lg-reaction-check", class extends HTMLElement {
                static observedAttributes = ["style"];
                attributeChangedCallback() {
                    if (this.whenReady?.(this.style)) {
                        this.whenReady = null;
                        this.react();
                    }
                }
            });
            const reactive = document.body.appendChild(document.createElement("lg-reaction-check"));
            reactive.style.cssText = "display:block;width:120px;height:48px";
            reactive.whenReady = style => !!style.getPropertyValue("--lg-bezel");
            reactive.react = () => api.unregisterManagedElement(reactive);
            api.registerManagedElement(reactive, { ...config, hollow: true });
            for (let i = 0; i < 60 && reactive.whenReady; i++) await nextFrame();
            if (reactive.whenReady || /--lg-/.test(reactive.style.cssText) || painted(reactive)) {
                throw Error("Unfinished hollow teardown " + reactive.style.cssText);
            }
            api.registerManagedElement(reactive, config);
            await waitForPaint(reactive);
            reactive.whenReady = style => !style.getPropertyValue("--lg-filter");
            reactive.react = () => api.registerManagedElement(reactive, config);
            api.unregisterManagedElement(reactive);
            if (reactive.whenReady || !painted(reactive)) throw Error("Lost replacement on CSS removal");
            api.unregisterManagedElement(reactive);
            const material = { ...config, variant: "regular", radius: 14, pill: false, highlight: 0.8 };
            reactive.style.setProperty("--_lg-radius", "10px", "important");
            reactive.whenReady = style => style.getPropertyValue("--_lg-radius") === "14px";
            reactive.react = () => api.unregisterManagedElement(reactive);
            api.registerManagedElement(reactive, material);
            if (reactive.whenReady || reactive.classList.contains("lg-surface") ||
                reactive.style.getPropertyValue("--_lg-radius") !== "10px" ||
                reactive.style.getPropertyPriority("--_lg-radius") !== "important") {
                throw Error("Lost host styles after early release " + reactive.outerHTML);
            }
            api.registerManagedElement(reactive, material);
            api.registerManagedElement(reactive, { ...material, radius: 21, highlight: 0.6, dark: true });
            if (getComputedStyle(reactive).borderTopLeftRadius !== "21px" ||
                reactive.style.getPropertyValue("--_lg-rim-opacity") !== "0.6" ||
                !reactive.hasAttribute("data-lg-dark")) throw Error("Stale variant styles " + reactive.outerHTML);
            api.unregisterManagedElement(reactive);
            reactive.remove();
        }

        const items = roots.map(root => {
            const el = (root.ownerDocument ?? root).createElement("div");
            el.style.cssText = "width:100px;height:60px";
            (root.body ?? root).prepend(el);
            return el;
        });
        const glasses = items.map(item => api.createLiquidGlass(item, { engine: "lite", preset: "regular", sceneCanvas: image }));
        const renders = [];
        for (const engine of useWebkit ? ["lite"] : ["lite", "wasm-svg", "lite"]) {
            for (const glass of glasses) glass.update({ engine });
            for (let i = 0; i < 30; i++) {
                await nextFrame();
                if (items.every((el, index) => glasses[index].engine === engine &&
                    el.hasAttribute("data-lg-refracting") && /url\(#/.test(el.style.cssText))) break;
            }
            renders.push(items.map((el, i) => {
                const id = el.style.cssText.match(/url\(#([^)]*)\)/)?.[1];
                const filter = id && roots[i].getElementById(id);
                return { engine: glasses[i].engine, local: filter?.localName === "filter",
                    bitmap: filter?.querySelector("feImage")?.getAttribute("href") };
            }));
        }
        for (const instance of glasses) instance.destroy();
        api.destroyLiquidGlass();
        await nextFrame();
        const remaining = roots.map(root => root.querySelectorAll("filter, #svg-defs, [data-lg-defs]").length);
        items.forEach(el => el.remove());
        host.remove();
        frame.remove();
        return { color, afterMove, renders, remaining };
    }, useWebkit);
    assert.deepEqual(results.color, [32, 96, 238, 255], JSON.stringify(results));
    assert.deepEqual(results.afterMove, [0, 153, 68, 255]);
    for (const [index, row] of results.renders.entries()) {
        assert.ok(row[0].bitmap);
        assert.deepEqual(row, Array(3).fill({
            engine: index === 1 ? "wasm-svg" : "lite", local: true, bitmap: row[0].bitmap,
        }));
    }
    assert.deepEqual(results.remaining, [0, 0, 0]);
    console.log("Same-origin iframe pixels, shadow and document filter ownership OK");
}

export async function checkTouch(browser, bundle) {
    const page = await browser.newPage({
        isMobile: true, hasTouch: true, deviceScaleFactor: 2,
        viewport: { width: 390, height: 844 },
    });
    const errors = [];
    page.on("pageerror", e => errors.push(String(e)));
    page.on("console", e => {
        if (e.type() === "error") errors.push(e.text());
    });
    try {
        await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width">
            <div id="vue"></div><div id="svelte"></div>
            <div id="vertical" style="writing-mode:vertical-rl;width:130px;height:48px"></div>
            <iframe width="310" height="156"></iframe>`);
        await page.addScriptTag({ content: bundle });
        await page.tap("#svelte nav button:last-child");
        await page.waitForSelector('#svelte nav button:last-child[aria-selected="true"]', { timeout: 2500 });
        const result = await page.evaluate(async () => {
            const { api } = demo;
            const frames = async () => {
                for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
            };
            const el = document.getElementById("vertical");
            const lite = api.createLiquidGlass(el, { engine: "lite", sceneCanvas: document.createElement("canvas") });
            await frames();
            const id = el.style.cssText.match(/url\(#([^)]*)\)/)?.[1];
            const map = document.getElementById(id)?.querySelector("feImage");
            const size = [map?.getAttribute("width"), map?.getAttribute("height")];
            lite.destroy();

            // Exercise the scene-crop path in Chromium without relying on another browser installation.
            window.__LG_FORCE_CHROMIUM__ = false;
            const doc = document.querySelector("iframe").contentDocument;
            doc.body.style.margin = "0";
            doc.body.innerHTML = `<canvas width="300" height="600"></canvas>
                <div style="position:fixed;left:0;top:0;width:100px;height:50px"></div>`;
            const canvas = doc.querySelector("canvas");
            const context = canvas.getContext("2d");
            context.fillStyle = "red";
            context.fillRect(0, 0, 300, 100);
            context.fillStyle = "blue";
            context.fillRect(0, 100, 300, 500);
            const panel = doc.querySelector("div");
            const instance = api.createLiquidGlass(panel, { engine: "lite", sceneCanvas: canvas });
            const crop = panel.querySelector("canvas");
            const pixel = () => Array.from(crop.getContext("2d").getImageData(20, 20, 1, 1).data);
            await frames();
            const before = pixel();
            doc.defaultView.scrollTo(0, 160);
            await frames();
            const after = pixel();
            instance.destroy();
            delete window.__LG_FORCE_CHROMIUM__;
            await demo.unmount();
            api.destroyLiquidGlass();
            return {
                coarse: matchMedia("(pointer: coarse)").matches, size, before, after,
                scroll: doc.defaultView.scrollY, canvasWidth: crop.width, stats: api.getGlassDiagnostics(),
            };
        });
        assert.equal(result.coarse, true);
        assert.deepEqual(result.size, ["130", "48"]);
        assert.equal(result.scroll, 160);
        assert.deepEqual(result.before, [255, 0, 0, 255]);
        assert.deepEqual(result.after, [0, 0, 255, 255]);
        assert.equal(result.canvasWidth, 0);
        assert.equal(result.stats.glass.activeElements, 0);
        assert.deepEqual(errors, []);
        console.log("Touch, vertical writing mode, iframe scrolling and crop teardown OK");
    } finally {
        await page.close();
    }
}
