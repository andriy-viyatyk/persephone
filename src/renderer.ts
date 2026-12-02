// Keep this first so the shared cascade layer order is established before any component stylesheet.
import "./renderer/theme/style-layers.css";
import "./renderer/i18n/startup";
import { loadMonacoNls } from "./renderer/i18n/monaco-nls";
import "./renderer/theme/root.css";
import { customThemeCatalog } from "./renderer/theme/custom-theme-catalog";
import { installThemeAtStartup } from "./renderer/theme/themes";
import { installDialogAnswerEvents } from "./renderer/scripting/ai-vision/event-log";
import { readBrowserSessionId } from "./shared/browser-session/session-window-arguments";

async function bootstrap(): Promise<(container: HTMLElement) => () => void> {
    // A dialog can close programmatically or over MCP before mount, so install before app.startup.
    installDialogAnswerEvents();
    const nlsReady = loadMonacoNls();
    if (nlsReady) await nlsReady;

    installThemeAtStartup(customThemeCatalog.loadSync().map((entry) => entry.theme));

    // Imported only after Monaco's messages are in place: these modules can pull in Monaco.
    const [{ app }, { api }] = await Promise.all([
        import("./renderer/api/app"),
        import("./ipc/renderer/api"),
        import("./renderer/api/settings"),
    ]);
    const rendererIndex = import("./renderer/index");
    await app.startup(rendererIndex);
    const cont = await rendererIndex;

    // A browser-session window is not an `openWindows` record: it signals main with `browser-session-ready` instead.
    if (!readBrowserSessionId(process.argv)) setTimeout(async () => {
        const startupRestore = app.pages.startupRestore;
        const firstPaint = new Promise<void>((resolve) => {
            const fallback = setTimeout(resolve, 1000);
            if (document.visibilityState === "hidden") return;
            requestAnimationFrame(() => {
                setTimeout(() => {
                    clearTimeout(fallback);
                    resolve();
                }, 0);
            });
        });
        startupRestore.setReadinessRetry(() => api.windowReady());
        try {
            await Promise.all([api.windowReady(), firstPaint]);
            startupRestore.release();
        } catch (error) {
            startupRestore.acknowledgementFailed(error);
        }
    }, 0);
    window.addEventListener("beforeunload", () => {
        app.pages.startupRestore.close();
    }, { once: true });
    return cont.mount;
}

async function startRenderer(): Promise<void> {
    const mount = await bootstrap();
    const root = document.getElementById("root");
    if (root) mount(root);
}

void startRenderer();
