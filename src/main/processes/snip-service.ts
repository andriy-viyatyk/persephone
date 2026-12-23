import { spawn } from "child_process";
import { app, nativeImage } from "electron";
import path from "path";
import { openWindows } from "../windows/open-windows";
import { helperExecutableName } from "../../shared/platform";
import { getPlatformFeature } from "../../shared/platform-features";

/** Resolve the persephone-snip helper path (also hosts the clipboard subcommands
 *  used by `clip-service.ts`. Packaged: beside persephone.exe; dev:
 *  the local cargo release build. */
export function getSnipToolPath(): string {
    if (app.isPackaged) {
        return path.join(path.dirname(process.execPath), helperExecutableName("persephone-snip"));
    }
    return path.join(__dirname, "../../snip-tool/target/release", helperExecutableName("persephone-snip"));
}

export async function startScreenSnip(hideWindows: boolean): Promise<string | null> {
    if (!getPlatformFeature("screen.snip").available) return null;
    const snipExe = getSnipToolPath();

    // "Snip Persephone" (hideWindows === false) leaves every window untouched so the
    // user can snip Persephone's own content. The snip tool captures the screen before
    // showing its overlay, so the live Persephone window is included in the snapshot.
    if (hideWindows) {
        openWindows.hideWindows();
        // Give Windows time to fully hide the app windows and repaint the desktop.
        await new Promise((r) => setTimeout(r, 200));
    }

    try {
        const pngBuffer = await new Promise<Buffer | null>((resolve) => {
            const child = spawn(snipExe, [], {
                stdio: ["ignore", "pipe", "pipe"],
                windowsHide: false,
            });

            const chunks: Buffer[] = [];
            child.stdout.on("data", (chunk: Buffer) => { chunks.push(chunk); });
            child.stderr.setEncoding("utf8");
            child.stderr.on("data", (chunk: string) => {
                console.error("snip-tool:", chunk);
            });

            child.on("close", (code) => {
                if (code === 0 && chunks.length > 0) {
                    resolve(Buffer.concat(chunks));
                } else {
                    if (code !== 0) {
                        console.error(`snip-tool exited with code ${code}`);
                    }
                    resolve(null);
                }
            });

            child.on("error", (err) => {
                console.error("Failed to start snip tool:", err);
                resolve(null);
            });
        });

        if (!pngBuffer) return null;

        const img = nativeImage.createFromBuffer(pngBuffer);
        return img.isEmpty() ? null : img.toDataURL();
    } finally {
        if (hideWindows) openWindows.showWindows();
    }
}
