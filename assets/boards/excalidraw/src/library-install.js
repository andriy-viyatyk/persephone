// The drawing's side of the shared library: the store behind it, and a library returned from the public catalog.

import { t } from "./i18n.js";
import { errorMessage } from "./image.js";
import { createLibraryStore } from "./library-store.js";

// Public libraries are JSON of shapes and text (images are refused by Excalidraw), expected well under 2 MB.
// 10 MiB leaves room and bounds what is parsed, merged into the shared file and sent to every open drawing.
const MAX_LIBRARY_DOWNLOAD_BYTES = 10 * 1024 * 1024;

function decodedLibraryUrl(encodedUrl) {
    let decoded;
    try {
        decoded = decodeURIComponent(encodedUrl);
    } catch {
        throw new Error(t("library.install.invalidUrl"));
    }
    const url = new URL(decoded);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new Error(t("library.install.protocol"));
    }
    return url.toString();
}

function downloadedItems(data) {
    const items = data?.libraryItems ?? data?.library;
    const valid = data?.type === "excalidrawlib" && (data.version === 1 || data.version === 2)
        && Array.isArray(items) && items.length > 0
        && items.every((item) => Array.isArray(item) || Array.isArray(item?.elements));
    if (!valid) throw new Error(t("library.install.notLibrary"));
    return items;
}

export function createLibraryInstaller({ persephone, restoreLibraryItems }) {
    let excalidrawApi = null;
    let libraryStore;
    let libraryLoadPromise = Promise.resolve();

    async function downloadLibrary(url) {
        const response = await persephone.fetch(url);
        if (!response.ok) throw new Error(t("library.install.http", { status: response.status }));
        const reader = response.body.getReader();
        const chunks = [];
        let length = 0;
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            length += value.byteLength;
            if (length > MAX_LIBRARY_DOWNLOAD_BYTES) {
                await reader.cancel();
                throw new Error(t("library.install.tooLarge"));
            }
            chunks.push(value);
        }
        // `text()` of a blob decodes UTF-8 and drops a BOM.
        return JSON.parse(await new Blob(chunks).text());
    }

    async function installReturnedLibrary(event) {
        const api = excalidrawApi;
        if (!api) return;
        const encodedUrl = event.hash.addLibrary?.[0];
        if (!encodedUrl) return;

        await libraryLoadPromise;
        const libraryUrl = decodedLibraryUrl(encodedUrl);
        const items = downloadedItems(await downloadLibrary(libraryUrl));
        const add = t("library.confirm.add");
        const answer = await persephone.call("ui.confirm", {
            args: [t("library.confirm.message", { count: items.length }),
                { title: t("library.confirm.title"), buttons: [add, t("library.confirm.cancel")] }],
        });
        if (answer !== add) return;

        // Excalidraw's duplicate check compares versionNonce, which restore may invent, so filter by id too.
        const incoming = libraryStore.normalize(items, "published");
        await api.updateLibrary({
            merge: true,
            prompt: false,
            openLibraryMenu: true,
            libraryItems: (current) => incoming.filter((item) => !current.some((own) => own.id === item.id)),
        });
    }

    return {
        attach(api) {
            excalidrawApi = api;
            libraryStore = createLibraryStore({
                persephone,
                restoreItems: restoreLibraryItems,
                applyItems: (updater) => api.updateLibrary({ libraryItems: updater, merge: false }),
            });
            libraryLoadPromise = libraryStore.start();
        },
        onLibraryChange(items) {
            libraryStore?.onLibraryChange(items);
        },
        handleReturn(event) {
            void installReturnedLibrary(event).catch((error) => {
                persephone.notify(t("library.install.failed", { error: errorMessage(error) }), "error");
            });
        },
        dispose() {
            libraryStore?.dispose();
        },
    };
}
