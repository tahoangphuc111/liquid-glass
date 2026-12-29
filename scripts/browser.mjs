import { chromium } from "playwright-core";

export function launchChrome() {
    const executablePath = process.env.CHROME_PATH;
    return chromium.launch(executablePath ? { executablePath } : { channel: "chrome" });
}
