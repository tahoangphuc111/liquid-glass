import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { launchChrome } from "./browser.mjs";
import { installFixture } from "./install-fixture.mjs";

const dir = mkdtempSync(join(tmpdir(), "liquid-react18-"));
const require = createRequire(join(dir, "package.json"));
async function bundle(contents, platform) {
    const result = await build({
        stdin: { contents, resolveDir: dir, loader: "tsx" },
        write: false, platform, jsx: "automatic", bundle: true,
        define: { "process.env.NODE_ENV": '"development"' },
    });
    return result.outputFiles[0].text;
}

let browser;
try {
    installFixture("react18", dir);
    assert.equal(require("react/package.json").version, "18.3.1");
    execFileSync(process.execPath, [resolve("node_modules/typescript/bin/tsc"), "--noEmit", "--target", "es2022",
        "--jsx", "react-jsx", "--module", "nodenext", "--strict", "app.tsx"], { cwd: dir, stdio: "inherit" });
    writeFileSync(join(dir, "render.cjs"), await bundle(`
        import { renderToString } from "react-dom/server";
        import { App } from "./app";
        module.exports = renderToString(<App />);
    `, "node"));
    const html = require("./render.cjs");
    assert.match(html, /border-radius:17px/);
    browser = await launchChrome();
    const page = await browser.newPage();
    const errors = [];
    page.on("console", msg => {
        if (["error", "warning"].includes(msg.type())) errors.push(msg.text());
    });
    page.on("pageerror", e => errors.push(e.message));
    page.setDefaultTimeout(5000);
    await page.setContent(`<div id="app">${html}</div>`);
    await page.addScriptTag({ content: await bundle(`
        import { hydrateRoot } from "react-dom/client";
        import { App } from "./app";
        window.app = hydrateRoot(document.querySelector("#app"), <App />);
    `, "browser") });
    await page.waitForSelector('[data-switch-value="a"][aria-selected="true"]');
    await page.locator('[data-switch-value="b"]').click();
    await page.waitForFunction(() => document.querySelector("#surface").textContent === "b");
    await page.locator('[aria-label="radius"]').press("ArrowRight");
    await page.waitForFunction(() => document.querySelector("#surface").style.getPropertyValue("--lg-radius") === "18px");
    await page.evaluate(() => window.app.unmount());
    assert.equal(await page.locator("#app > *").count(), 0);
    assert.deepEqual(errors, []);
    console.log("React 18.3.1 StrictMode SSR hydration, controlled switch and slider, teardown OK");
} finally {
    await browser?.close();
    rmSync(dir, { recursive: true, force: true });
}
