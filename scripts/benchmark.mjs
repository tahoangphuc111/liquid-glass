// Run after npm run build. An optional path selects another build for comparisons.
import { strict as assert } from "node:assert";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";

const { window } = new JSDOM("<main></main>", { pretendToBeVisual: true });
for (const key of ["window", "document", "HTMLElement", "Node", "SVGElement", "MutationObserver"]) {
    globalThis[key] = window[key];
}
const frames = new Map();
let id = 0;
window.requestAnimationFrame = globalThis.requestAnimationFrame = (fn) => (frames.set(++id, fn), id);
window.cancelAnimationFrame = globalThis.cancelAnimationFrame = (token) => frames.delete(token);
function flushFrame() {
    const batch = Array.from(frames.values());
    frames.clear();
    for (const fn of batch) fn(performance.now());
}
const api = await import(pathToFileURL(resolve(process.argv[2] ?? "dist/index.js")));
const source = document.querySelector("main");
source.getBoundingClientRect = () => new window.DOMRect(0, 0, 200, 100);
const noop = () => {};
// Exercise scheduling and quality negotiation without measuring rasterization.
window.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, {
    get: (target, name) => target[name] ?? noop,
});

function median(values) {
    return values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
}

function benchmark(name, sizes, setup) {
    for (const n of sizes) {
        const wall = [], cpu = [];
        let count;
        for (let i = -3; i < 11; ++i) {
            const { run, verify } = setup(n);
            const startCpu = process.cpuUsage();
            const start = performance.now();
            run();
            const elapsed = performance.now() - start;
            const usage = process.cpuUsage(startCpu);
            count = verify();
            if (i >= 0) {
                wall.push(elapsed);
                cpu.push((usage.user + usage.system) / 1000);
            }
        }
        console.log(name, n, "median ms", median(wall).toFixed(3),
            "CPU ms", median(cpu).toFixed(3), "count", count);
    }
}

benchmark("ready/cancel", [1000, 4000, 16000], (n) => {
    assert.equal(api.isWasmReady(), false);
    const cancel = Array.from({ length: n }, () => api.onWasmReady(() => assert.fail()));
    return {
        run() { for (let i = n - 1; i >= 0; --i) cancel[i](); },
        verify() { return n; },
    };
});
api.initWasmSimdModule();

benchmark("scene/pause+resume+release", [32, 256, 1024, 4096], (n) => {
    let reads = 0;
    function quality() {
        ++reads;
        return { radius: 12, pixelRatio: 1 };
    }
    const leases = Array.from({ length: n }, () => api.acquireSharedSceneCapture(source, quality));
    flushFrame();
    assert.equal(leases[0].canvas?.width, 200);
    reads = 0;
    return {
        run() {
            for (const lease of leases) lease.setActive(false);
            for (const lease of leases) lease.setActive(true);
            flushFrame();
            for (const lease of leases) lease.destroy();
            flushFrame();
        },
        verify() {
            assert.equal(leases[0].canvas, null);
            assert.equal(frames.size, 0);
            return reads;
        },
    };
});

for (const change of [true, false]) {
    benchmark(change ? "css/changed" : "css/unchanged", [8, 64, 256], (n) => {
        const card = document.body.appendChild(document.createElement("div"));
        const vars = (v) => Object.fromEntries(Array.from({ length: n }, (_, i) => ["--p" + i, v]));
        const instance = api.glassEffect(card, { engine: "css", injectStyles: false, css: vars(1) });
        const css = vars(change ? 2 : 1);
        let scans = 0;
        const item = card.style.item.bind(card.style);
        card.style.item = (i) => { ++scans; return item(i); };
        return {
            run() { instance.update({ css }); },
            verify() {
                const count = scans;
                assert.equal(card.style.getPropertyValue("--p0"), String(css["--p0"]));
                instance.destroy();
                assert.equal(card.style.getPropertyValue("--p0"), "");
                card.remove();
                return count;
            },
        };
    });
}
window.close();
