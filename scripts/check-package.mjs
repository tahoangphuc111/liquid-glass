// Run against the build exactly as a package consumer would, without a browser.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve, dirname } from "node:path";
import { gzipSync } from "node:zlib";

const require = createRequire(import.meta.url);
const { name, exports: entries } = require("../package.json");
for (const [subpath, entry] of Object.entries(entries)) {
    if (typeof entry === "string") {
        readFileSync(entry);
        continue;
    }
    const path = subpath.replace(".", name);
    const esm = await import(path);
    const cjs = require(path);
    assert.deepEqual(Object.keys(esm).sort(), Object.keys(cjs).sort(), path);
    for (const format of ["import", "require"]) {
        assert.ok(readFileSync(entry[format].types).length > 0, path);
    }
    if (subpath === "./react" || subpath === "./next") {
        for (const format of ["import", "require"]) {
            assert.match(readFileSync(entry[format].default, "utf8"), /^"use client";/);
        }
    }
}

const { getGlassDiagnostics } = await import(name + "/diagnostics");
const root = await import(name);
const wasm = await import(name + "/wasm");
assert.equal(wasm.preloadGlassWasm, root.preloadGlassWasm);
assert.equal(wasm.isWasmReady(), false);
assert.equal(await wasm.preloadGlassWasm(), true);
assert.equal(root.isWasmReady(), true);
assert.equal(wasm.createDisplacementMap(81, 41, { preset: "clear" }).bitmapHeight, 123);
assert.equal(root.getGlassDiagnostics, getGlassDiagnostics);
root.applyQualityTier(1);
assert.equal(getGlassDiagnostics().tier, 1);
assert.equal((await import(name + "/ssr")).buildGlassCssStyle({ radius: 14 }).borderRadius, "14px");

// Count local ESM files once each, including re-exports and bare side-effect imports.
function graph(entry, seen = new Map()) {
    const path = resolve(entry);
    if (seen.has(path)) return seen;
    const source = readFileSync(path, "utf8");
    seen.set(path, source);
    for (const match of source.matchAll(/(?:from|import)\s*["'](\.\.?\/[^"']+\.js)["']/g)) {
        graph(resolve(dirname(path), match[1]), seen);
    }
    return seen;
}

for (const path of [".", "./ssr", "./color", "./motion", "./optics", "./capture", "./wasm"]) {
    const sources = [...graph(entries[path].import.default).values()];
    if (path !== ".") {
        for (const source of sources) {
            assert.doesNotMatch(source, /HTMLElement\.prototype\.glassEffect|class GlassWebglRenderer/);
            if (path !== "./wasm") assert.doesNotMatch(source, /AGFzbQE/);
        }
    }
    const sum = (size) => sources.reduce((total, source) => total + size(source), 0);
    console.log(path, "files", sources.length, "bytes", sum(s => Buffer.byteLength(s)),
        "gzip", sum(s => gzipSync(s).length));
}
