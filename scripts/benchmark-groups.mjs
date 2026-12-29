// Exercise real MutationObserver delivery, including queued group cleanup.
import { build } from "esbuild";
import { launchChrome } from "./browser.mjs";

const browser = await launchChrome();
try {
    for (const file of process.argv.length > 2 ? process.argv.slice(2) : ["dist/index.js"]) {
        const bundle = await build({
            entryPoints: [file], write: false, bundle: true, minify: true, globalName: "glass",
        });
        const page = await browser.newPage();
        const errors = [];
        page.on("pageerror", error => errors.push(error));
        await page.addScriptTag({ content: bundle.outputFiles[0].text });
        const rows = await page.evaluate(async () => {
            const rows = [];
            for (const count of [32, 256, 1024]) {
                const root = document.createElement("div");
                root.innerHTML = '<aside></aside>' + '<button></button>'.repeat(count);
                const group = glass.glassEffect("button", { root, observe: true, engine: "css", injectStyles: false });
                const aside = root.firstElementChild;
                const member = root.lastElementChild;
                const unrelated = aside.appendChild(document.createElement("article"));
                const contains = root.contains.bind(root);
                let checks = 0;
                for (const moving of [false, true]) {
                    const node = moving ? member : unrelated;
                    const parent = node.parentNode;
                    const batch = async () => {
                        for (let i = 0; i < 64; i++) {
                            parent.appendChild(node);
                            await Promise.resolve();
                            await Promise.resolve();
                        }
                    };
                    const samples = [];
                    for (let i = -3; i < 13; i++) {
                        const start = performance.now();
                        await batch();
                        if (i >= 0) samples.push(performance.now() - start);
                    }
                    root.contains = el => { checks++; return contains(el); };
                    checks = 0;
                    await batch();
                    delete root.contains;
                    if (group.instances.length !== count || group.instances.at(-1).element !== member) {
                        throw new Error("Incorrect group after DOM moves");
                    }
                    samples.sort((a, b) => a - b);
                    rows.push({ count, moving, medianMs: samples[6], checks });
                }
                group.destroy();
            }
            return rows;
        });
        if (errors.length) throw errors[0];
        console.log(browser.version(), file, rows);
        await page.close();
    }
} finally {
    await browser.close();
}
