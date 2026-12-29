// Build first. Test the actual archive from a separate package scope, with the
// project's development dependencies available to the consuming application.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { smoke } from "./smoke.mjs";

const dir = mkdtempSync(resolve(".liquid-consumer-"));
try {
    const npm = process.env.npm_execpath;
    const packArgs = ["pack", "--json", "--ignore-scripts", "--pack-destination", dir];
    const [archive] = JSON.parse(execFileSync(npm ? process.execPath : "npm",
        npm ? [npm, ...packArgs] : packArgs, { encoding: "utf8" }));
    const pkg = join(dir, "node_modules", archive.name);
    mkdirSync(pkg, { recursive: true });
    execFileSync("tar", ["-xzf", join(dir, archive.filename), "-C", pkg, "--strip-components=1"]);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ private: true, type: "module" }));
    for (const extension of ["mts", "cts"]) {
        copyFileSync("scripts/consumer.mts", join(dir, "consumer." + extension));
    }
    execFileSync(process.execPath, [resolve("node_modules/typescript/bin/tsc"), "--module", "nodenext",
        "--target", "es2022", "--strict", "--noEmit", "consumer.mts", "consumer.cts"], { cwd: dir, stdio: "inherit" });
    console.log(archive.filename, archive.size, "bytes, strict ESM and CJS consumers OK");
    // Some apps rely only on prototype installation and import no named exports.
    const result = await build({
        stdin: { contents: `import "${archive.name}";`, resolveDir: dir },
        bundle: true, write: false, minify: true, logLevel: "silent",
    });
    assert.deepEqual(result.warnings.map(warning => warning.text), []);
    const dom = new JSDOM("<button></button>", { runScripts: "outside-only" });
    try {
        const element = dom.window.document.querySelector("button");
        assert.equal(element.glassEffect, undefined);
        dom.window.eval(result.outputFiles[0].text);
        const instance = element.glassEffect({ engine: "css", radius: 17 });
        assert.equal(element.style.getPropertyValue("--lg-radius"), "17px");
        instance.destroy();
        assert.equal(element.style.getPropertyValue("--lg-radius"), "");
        console.log("Bundled side-effect import, CSS setup and teardown OK");
    } finally {
        dom.window.close();
    }
    if (process.argv.includes("--browser")) await smoke(dir, archive.name, process.argv.includes("--webkit"));
} finally {
    rmSync(dir, { recursive: true, force: true });
}
