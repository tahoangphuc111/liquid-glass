import assert from "node:assert/strict";
import { resolve } from "node:path";
import { createServer } from "vite";
import { launchChrome } from "./browser.mjs";

const server = await createServer({
    root: resolve("playground"), logLevel: "error",
    server: { host: "127.0.0.1", port: 0, fs: { allow: [resolve(".")] } },
});
let browser;
try {
    await server.listen();
    browser = await launchChrome();
    const page = await browser.newPage({ viewport: { width: 1350, height: 940 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(5000);
    await page.goto(server.resolvedUrls.local[0]);
    const waitForEngine = engine => page.waitForFunction(expected =>
        document.querySelector("#engine-badge")?.textContent === expected &&
        document.querySelector("#glass-panel")?.dataset.lgEngine === expected, engine);
    await waitForEngine("wasm-svg");
    const count = await page.locator("[data-lg-surface]").count();
    assert.ok(count > 0);
    const selected = page.locator("#glass-switch [aria-selected=true]");
    await page.click("[data-switch-value=library]");
    await page.waitForSelector("[data-switch-value=library][aria-selected=true]");
    for (const mode of ["css", "webgl", "lite", "wasm-svg", "auto"]) {
        await page.selectOption("#ctrl-engine", mode);
        await waitForEngine(mode === "auto" ? "wasm-svg" : mode);
        assert.equal(await selected.getAttribute("data-switch-value"), "library");
        assert.equal(await page.locator("[data-lg-surface]").count(), count);
    }
    await page.selectOption("#ctrl-preset", "clear");
    const dark = () => page.evaluate(() => document.documentElement.classList.contains("dark"));
    const initial = await dark();
    await page.click("#toggle-theme");
    assert.equal(await dark(), !initial);
    await page.click("#reset-controls");
    await waitForEngine("wasm-svg");
    assert.equal(await page.inputValue("#ctrl-preset"), "regular");
    assert.equal(await selected.getAttribute("data-switch-value"), "library");
    assert.deepEqual(errors, []);
    console.log("Playground renderer transitions, selection, theme and reset OK");
} finally {
    await browser?.close();
    await server.close();
}
