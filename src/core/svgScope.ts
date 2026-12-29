import { SVG_NS } from "./config.js";

type Scope = Document | ShadowRoot;

// Fragment identifiers are local to their document or shadow tree. Keep the
// scope out of the bitmap key so identical geometry can still share a decode.
const prefixes = new WeakMap<Scope, string>();
// The original scope may outlive a document that adopted its definitions.
const containers = new WeakMap<Scope, WeakRef<SVGDefsElement>>();
const owned = new WeakSet<SVGDefsElement>();
let serial = 0;

export function filterPrefix(scope: Scope): string {
    if (scope === document) return "";
    let prefix = prefixes.get(scope);
    if (!prefix) {
        prefix = "@" + ++serial + "|";
        prefixes.set(scope, prefix);
    }
    return prefix;
}

export function ensureSvgDefs(scope: Scope): SVGDefsElement | null {
    const current = containers.get(scope)?.deref();
    if (current?.isConnected && current.getRootNode() === scope) return current;
    const existing = scope.querySelector<SVGDefsElement>("svg defs#svg-defs");
    if (existing) {
        // Restore the live subtree on an exact snapshot replacement. Appending
        // the live filter to the clone would leave duplicate fragment IDs.
        const svg = current?.parentElement;
        if (current && !current.isConnected && owned.has(current) && svg?.hasAttribute("data-lg-defs") &&
            existing.parentElement?.isEqualNode(svg)) {
            existing.parentElement.replaceWith(svg);
            return current;
        }
        containers.set(scope, new WeakRef(existing));
        return existing;
    }
    const doc = scope.ownerDocument ?? scope;
    const parent = "host" in scope ? scope : scope.body;
    if (!parent) return null;
    const svg = doc.createElementNS(SVG_NS, "svg");
    svg.setAttribute("width", "0");
    svg.setAttribute("height", "0");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("data-lg-defs", "");
    svg.style.cssText = "position:fixed;top:0;left:0;width:0;height:0;overflow:hidden;pointer-events:none";
    const defs = doc.createElementNS(SVG_NS, "defs");
    defs.id = "svg-defs";
    svg.append(defs);
    parent.append(svg);
    containers.set(scope, new WeakRef(defs));
    owned.add(defs);
    return defs;
}

export function releaseEmptyDefs(defs: Element | null): void {
    if (!defs || defs.childElementCount || !owned.has(defs as SVGDefsElement)) return;
    const svg = defs.parentElement;
    if (svg?.childElementCount === 1 && svg.hasAttribute("data-lg-defs")) svg.remove();
}

export function releaseDocumentDefs(): void {
    if (typeof document === "undefined") return;
    releaseEmptyDefs(containers.get(document)?.deref() ?? null);
    containers.delete(document);
}
