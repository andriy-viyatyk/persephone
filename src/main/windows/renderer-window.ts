import { app, type BrowserWindow, type WebPreferences } from "electron";
import path from "node:path";
import { STARTUP_DATA_DIR_ARG } from "../../shared/application-profile";
import { applicationProfileName } from "../app/application-profile";
import { appPartition } from "../core/constants";
import { errMessage } from "../../shared/utils";
import { getAssetPath, getDataFolder } from "../core/utils";

/** Web preferences of every window that runs the app renderer bundle; `extraArguments` selects its mode. */
export function appRendererWebPreferences(extraArguments: string[]): WebPreferences {
    return {
        preload: path.join(__dirname, "preload.js"),
        partition: appPartition,
        nodeIntegration: true,
        contextIsolation: false,
        additionalArguments: [
            `${STARTUP_DATA_DIR_ARG}${getDataFolder()}`,
            `--persephone-preferred-languages=${JSON.stringify(app.getPreferredSystemLanguages())}`,
            `--persephone-languages-dir=${getAssetPath("languages")}`,
            ...(applicationProfileName() ? [`--persephone-application-profile=${applicationProfileName()}`] : []),
            ...extraArguments,
        ],
        // webSecurity stays off because the renderer reads cross-origin responses with
        // Chromium fetch — favicon cache, Image editor, the in-app MCP client (which must send no Origin:
        // the MCP servers refuse browser requests, and user scripts' global fetch — and the dev
        // origin (http://localhost) loads file:// media. It grants nothing an attacker in this window lacks:
        // nodeIntegration already bypasses SOP. Guest content stays isolated (sandboxed preview, board://).
        webSecurity: false,
        webviewTag: true,
        plugins: true,
        nodeIntegrationInSubFrames: false,
        spellcheck: false,
    };
}

export function loadRendererDocument(window: BrowserWindow): void {
    const loading = MAIN_WINDOW_VITE_DEV_SERVER_URL
        ? window.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL)
        : window.loadFile(path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`));
    // `did-fail-load` handles the window; this only keeps the rejection from being unhandled.
    loading.catch((error: unknown) => console.warn("The window did not load: " + errMessage(error)));
}
