import { execFileSync } from "node:child_process";
import { cpSync } from "node:fs";

function npm(args, cwd) {
    const cli = process.env.npm_execpath;
    return execFileSync(cli ? process.execPath : "npm", cli ? [cli, ...args] : args, { cwd, encoding: "utf8" });
}

// Keep peer versions isolated from the repo and test the actual package archive.
export function installFixture(name, dir) {
    cpSync(`scripts/${name}-fixture`, dir, { recursive: true });
    const [archive] = JSON.parse(npm(["pack", "--ignore-scripts", "--json", "--pack-destination", dir], process.cwd()));
    npm(["install", "--no-audit", "--no-fund", "--no-save", "--ignore-scripts", "--prefer-offline",
        "./" + archive.filename], dir);
    return archive;
}
