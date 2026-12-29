// Opt-in production fixture. Only the temporary Next app installs its dependencies.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installFixture } from "./install-fixture.mjs";
import { launchChrome } from "./browser.mjs";

const root = process.cwd();
const dir = mkdtempSync(join(tmpdir(), "liquid-next-"));
let app, server, browser;
try {
    process.env.NEXT_TELEMETRY_DISABLED = "1";
    const archive = installFixture("next", dir);
    process.chdir(dir);
    const require = createRequire(join(dir, "package.json"));
    execFileSync(process.execPath, [require.resolve("next/dist/bin/next"), "build"], { stdio: "inherit" });
    app = require("next")({ dev: false, dir });
    await app.prepare();
    server = createServer(app.getRequestHandler());
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    const base = "http://127.0.0.1:" + server.address().port;
    browser = await launchChrome();
    const page = await browser.newPage();
    const errors = [];
    page.on("console", msg => {
        if (msg.type() === "error") errors.push(msg.text());
    });
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(10000);
    const item = value => page.locator('[data-switch-value="' + value + '"]');
    const check = async value => {
        await page.waitForSelector('[data-switch-value="' + value + '"][aria-selected=true]');
        assert.equal(await page.locator("[aria-selected=true]").count(), 1);
        assert.equal(await item("no").getAttribute("href"), null);
    };
    const response = await page.goto(base + "/docs");
    assert.ok((await response.text()).includes("border-radius:17px"));
    await check("docs");
    assert.equal(await page.locator("#static").evaluate(el => el.style.borderRadius), "17px");
    await page.evaluate(() => { window.mounted = 123; });
    await page.getByText("Begin", { exact: true }).click();
    await page.waitForFunction(() => window.reachedGate);
    const move = page.getByText("Move", { exact: true });
    await move.click();
    await page.locator("output", { hasText: "initial" }).waitFor();
    await page.evaluate(() => window.completeTransition());
    await page.getByText("Committed", { exact: true }).waitFor();
    await move.click();
    await page.locator("output", { hasText: "updated" }).waitFor();

    await item("home").click();
    await page.waitForURL(base + "/");
    await check("home");
    await page.goBack();
    await check("docs");
    await page.goForward();
    await check("home");
    await page.evaluate(() => history.pushState(null, "", "/docs/deep"));
    await check("docs");
    await page.evaluate(() => history.replaceState(null, "", "/"));
    await check("home");
    assert.equal(await page.evaluate(() => window.mounted), 123);
    assert.deepEqual(errors, []);
    console.log(archive.filename, archive.size, "bytes. SSR, Suspense, navigation and hydration OK");
} finally {
    await browser?.close();
    server?.closeAllConnections();
    server?.close();
    await app?.close();
    process.chdir(root);
    rmSync(dir, { recursive: true, force: true });
}
