// The board's composition root: loads the libraries, builds the parts and renders Excalidraw.

import { createAgentModel } from "./agent-model.js";
import { createExporter } from "./export.js";
import { createImageInserter } from "./image.js";
import { createErrorView } from "./error-view.js";
import { createIntentHandler } from "./intents.js";
import { createLibraryInstaller } from "./library-install.js";
import { createSceneReader } from "./scene-reader.js";
import { createSceneSync } from "./scene-sync.js";
import { createToolbar } from "./toolbar.js";

// Static imports run before this line, so everything under lib/ is imported dynamically, after it.
window.EXCALIDRAW_ASSET_PATH = "./lib/";

const reactModule = await import("react");
const React = reactModule.default ?? reactModule;
const { createRoot } = await import("react-dom/client");
const {
    Excalidraw,
    FONT_FAMILY,
    languages,
    convertToExcalidrawElements,
    exportToBlob,
    exportToSvg,
    serializeAsJSON,
    restoreLibraryItems,
    restore,
    restoreElements,
    isInvisiblySmallElement,
    CaptureUpdateAction,
} = await import("../lib/index.js");
const { parseMermaidToExcalidraw } = await import(
    "../lib/deps/excalidraw-mermaid-to-excalidraw.js",
);

const BUNDLED_LOCALE_CODES = [
    "uk-UA", "pl-PL", "lt-LT", "lv-LV", "ro-RO", "sk-SK", "hu-HU", "de-DE",
    "fr-FR", "es-ES", "pt-BR", "it-IT", "zh-CN", "ja-JP", "ko-KR",
];

function resolveLangCode(appLocale) {
    const normalizedLocale = typeof appLocale === "string" ? appLocale.toLowerCase() : "";
    const bundledLanguages = languages.filter(language =>
        BUNDLED_LOCALE_CODES.some(code => code.toLowerCase() === language.code.toLowerCase()),
    );
    const exact = bundledLanguages.find(language => language.code.toLowerCase() === normalizedLocale);
    if (exact) return exact.code;
    const base = normalizedLocale.split("-")[0];
    return bundledLanguages.find(language => language.code.toLowerCase().split("-")[0] === base)?.code || "en";
}

const langCode = resolveLangCode(persephone.locale.code);

const readScene = createSceneReader({
    restore, restoreElements, isInvisiblySmallElement, convertToExcalidrawElements,
});
const sync = createSceneSync({ persephone, serializeAsJSON, readScene, CaptureUpdateAction });
await sync.load();
let libraryReturnUrl;
try {
    libraryReturnUrl = await persephone.navigation.createReturnUrl();
} catch (error) {
    console.error("Failed to create Excalidraw library return URL:", error);
}
// The drawing follows the app's theme until its own button picks the other one.
let appDark = !!persephone.theme.isDark;
let pickedDark; // undefined: the drawing follows the app
const theme = {
    isDark: () => pickedDark ?? appDark,
    toggle() {
        const next = !theme.isDark();
        pickedDark = next === appDark ? undefined : next; // back on the app's theme: follow it again
        renderBoard();
        toolbar.showTheme();
    },
};

const library = createLibraryInstaller({ persephone, restoreLibraryItems });
const exporter = createExporter({ persephone, sync, isDark: theme.isDark, exportToSvg, exportToBlob });
const insertImage = createImageInserter({ sync, convertToExcalidrawElements });
const handleIntent = createIntentHandler({
    sync,
    insertImage,
    converters: { convertToExcalidrawElements, parseMermaidToExcalidraw, FONT_FAMILY },
});
persephone.aiVision.expose(createAgentModel({ sync, exporter, insertImage }));

const toolbar = createToolbar({ persephone, sync, exporter, insertImage, theme });
toolbar.attach();
createErrorView({ persephone, sync });
sync.onBlockedChange(toolbar.showBlocked);

// Excalidraw carries its own light/dark palette and defaults to light, so without
// this it stays bright inside a dark Persephone. `initialData` is read once at
// mount, so re-rendering only updates `theme`; the scene is untouched.
const root = createRoot(document.getElementById("root"));

// Stable across renders, and seeds the scene only once: a theme re-render must not
// push the opening scene back over whatever the user has drawn since.
function adoptExcalidrawApi(api) {
    if (sync.api) return;
    sync.attach(api);
    library.attach(api);
    setTimeout(sync.markReady, 1000);
}

function renderBoard() {
    root.render(
        React.createElement(Excalidraw, {
            initialData: sync.scene,
            langCode,
            theme: theme.isDark() ? "dark" : "light",
            onChange: sync.onChange,
            excalidrawAPI: adoptExcalidrawApi,
            ...(libraryReturnUrl ? { libraryReturnUrl } : {}),
            onLibraryChange: library.onLibraryChange,
            UIOptions: {
                canvasActions: {
                    loadScene: false,
                    saveToActiveFile: false,
                    export: false,
                    toggleTheme: false,
                },
            },
        }),
    );
}

// `onThemeChange` invokes its callback immediately, which performs the first render.
const unsubscribeReturn = persephone.navigation.onReturn(library.handleReturn);
const unsubscribeTheme = persephone.onThemeChange((palette) => {
    appDark = !!palette.isDark;
    renderBoard();
    toolbar.showTheme();
});
const unsubscribeIntent = persephone.intent.onRequest((intent) => {
    void handleIntent(intent).catch((error) => intent.reject(error));
});

window.addEventListener("beforeunload", () => {
    sync.dispose();
    library.dispose();
    unsubscribeReturn();
    unsubscribeTheme();
    unsubscribeIntent();
    toolbar.dispose();
}, { once: true });
