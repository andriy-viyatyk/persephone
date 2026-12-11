import fs from "node:fs";
import path from "node:path";
import { app } from "electron";

export function getLauncherPath(): string {
    // In production: persephone-launcher.exe sits next to persephone.exe
    const exeDir = path.dirname(app.getPath("exe"));
    const launcherPath = path.join(exeDir, "persephone-launcher.exe");
    if (fs.existsSync(launcherPath)) {
        return launcherPath;
    }
    return app.getPath("exe");
}
