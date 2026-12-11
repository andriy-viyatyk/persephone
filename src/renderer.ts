// Keep this first so the shared cascade layer order is established before any component stylesheet.
import "./renderer/theme/style-layers.css";
import "./renderer/i18n/startup";
import { loadMonacoNls } from "./renderer/i18n/monaco-nls";
import "./renderer/theme/root.css";
import { customThemeCatalog } from "./renderer/theme/custom-theme-catalog";
import { installThemeAtStartup } from "./renderer/theme/themes";
import { installDialogAnswerEvents } from "./renderer/scripting/ai-vision/event-log";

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

    // Deferred one task so the first paint follows `app.startup` and the renderer index import.
    setTimeout(() => { void app.pages.startupRestore.acknowledgeWindowReady(() => api.windowReady()); }, 0);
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
