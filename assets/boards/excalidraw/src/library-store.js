// The one owner of the shared Excalidraw library: it loads the file, merges it with the drawing's list and writes it.
// Every drawing of every window shares one file, so a write replaces only the text that was read (writeFile
// `expected`), and a file that cannot be read is never written.

const LIBRARY_FILENAME = "library.excalidrawlib";
// A lock or an unplugged drive ends without a file event.
const LIBRARY_RETRY_MS = 5000;
// Each `conflict` means that another writer finished; this many in a row is a loop.
const WRITE_ATTEMPTS = 5;

function fnv1a(text) {
    let hash = 0x811c9dc5;
    for (let index = 0; index < text.length; index++) {
        hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, "0");
}

// Only what Excalidraw's restore does not invent: it may give an element a new version and versionNonce at every load.
function signature(item) {
    return JSON.stringify([item.status, item.name, item.elements.filter((e) => !e.isDeleted).map((e) => e.id)]);
}

const signatures = (items) => new Map(items.map((item) => [item.id, signature(item)]));
const itemsOf = (entries) => entries.filter((entry) => entry.item).map((entry) => entry.item);
const toEntry = (item) => ({ id: item.id, item, stored: item });

function differs(items, seen) {
    return items.length !== seen.size || items.some((item) => seen.get(item.id) !== signature(item));
}

// base: Map<id, signature>; mine: items; theirs: entries. Returns entries.
function merge(base, mine, theirs) {
    const byId = new Map(mine.map((item) => [item.id, item]));
    const theirIds = new Set(theirs.map((entry) => entry.id));
    const changed = (item) => base.get(item.id) !== signature(item); // also true when not in base
    const added = mine.filter((item) => !theirIds.has(item.id) && changed(item)).map(toEntry);
    const kept = theirs.flatMap((entry) => {
        if (!entry.item) return [entry];
        const item = byId.get(entry.id);
        if (!item) return base.has(entry.id) ? [] : [entry]; // removed here : new there
        return base.has(entry.id) && changed(item) ? [toEntry(item)] : [entry];
    });
    return [...added, ...kept];
}

function describe(error) {
    const message = error instanceof Error ? error.message : String(error);
    const code = typeof error?.code === "string" ? error.code : "";
    return code && !message.includes(code) ? `${code}: ${message}` : message;
}

const nameOf = (target) => target.split(/[\\/]/).pop();
const parentOf = (target) => target.replace(/[\\/][^\\/]*$/, "");

// A bare drive ("X:") is refused by the file calls; its root keeps the separator.
function folderPath(folder) {
    return /^[A-Za-z]:$/.test(folder) ? `${folder}/` : folder;
}

export function createLibraryStore({ persephone, restoreItems, applyItems }) {
    let folder = null;
    let configured = false;
    let generation = 0;
    let mine = []; // the drawing's list
    // id -> signature of the last list that the drawing and the file agreed on. It holds only items that the drawing
    // holds or held: an id in `seen` that the drawing lacks is read as "removed here" and leaves the file.
    let seen = new Map();
    let lastEntries = []; // the last good file entries
    let reported = false;
    let disposed = false;
    let unwatch;
    let watchingFolder = false; // false: `unwatch` is of the parent folder
    let retryTimer;
    let unsubscribeSettings;
    let chain = Promise.resolve();
    let queued = false;

    // Restore is not stable after one pass (an emptied text element goes only at the second), and Excalidraw restores
    // every list it is given. An item that it would drop is `null` here and is never given to it.
    function restore(item, status) {
        const once = restoreItems([structuredClone(item)], status)[0];
        return (once && restoreItems([once], status)[0]) ?? null;
    }

    // Deterministic ids, so that two loads and two windows agree and nothing multiplies.
    function prepare(rawItems, status) {
        const used = new Set();
        return rawItems.map((raw, position) => {
            const source = Array.isArray(raw) ? { status, elements: raw, created: 1 } : raw;
            if (!source || !Array.isArray(source.elements)) {
                return { id: source?.id ?? `raw-${position}`, item: null, stored: raw };
            }
            const baseId = source.id || `p-${fnv1a(JSON.stringify(source.elements))}`;
            let id = baseId;
            for (let copy = 2; used.has(id); copy++) id = `${baseId}-${copy}`;
            used.add(id);
            const elementIds = new Set();
            const elements = source.elements.map((element, index) => {
                if (!element || typeof element !== "object") return element;
                let elementId = element.id || `${id}-${index}`;
                if (elementIds.has(elementId)) elementId = `${elementId}-${index}`;
                elementIds.add(elementId);
                return { ...element, id: elementId };
            });
            const normalized = { ...source, id, elements, created: source.created ?? 1 };
            let item = null;
            try {
                item = restore(normalized, status);
            } catch (error) {
                console.error("A library item cannot be restored:", describe(error));
            }
            return { id, item, stored: source.id ? raw : normalized };
        });
    }

    const normalize = (rawItems, status) => itemsOf(prepare(rawItems, status));

    const filePath = () => `${folder.replace(/[\\/]+$/, "")}/${LIBRARY_FILENAME}`;

    async function resolveFolder() {
        const setting = await persephone.settings.get("library-path");
        if (typeof setting === "string" && setting.trim() !== "") {
            return { path: setting.replace(/(?!^)[\\/]+$/, ""), configured: true };
        }
        const userData = await persephone.call("fs.commonFolder", { args: ["userData"] });
        if (typeof userData !== "string" || userData.trim() === "") {
            throw new Error("Persephone user data folder is unavailable.");
        }
        return { path: `${userData}/data/excalidraw-lib`, configured: false };
    }

    // With full file access, `read` is true exactly when main can resolve the path; it does not block the window.
    const exists = (target) => persephone.getFileAccess(folderPath(target)).then((access) => access.read, () => false);

    async function readLibrary() {
        let text;
        try {
            text = await persephone.readFile(filePath(), { encoding: "utf8" });
        } catch (error) {
            if (error?.code !== "ENOENT" && error?.code !== "not-found") return { reason: describe(error) };
            // A configured folder that is gone together with its parent is unreachable, not empty.
            if (!configured || await exists(folder) || await exists(parentOf(folder))) return { text: null, entries: [], other: {} };
            return { reason: "the folder cannot be reached" };
        }
        try {
            const data = JSON.parse(text.replace(/^\uFEFF/, ""));
            const rawItems = data?.libraryItems ?? data?.library;
            if (Array.isArray(data) || !Array.isArray(rawItems)) throw new Error("it holds no library items");
            const { libraryItems: _items, library: _older, ...other } = data;
            return { text, entries: prepare(rawItems, "unpublished"), other };
        } catch (error) {
            return { reason: `the file is damaged: ${describe(error)}` };
        }
    }

    function serialize(other, entries) {
        const data = { ...other, libraryItems: entries.map((entry) => entry.stored) };
        if ("type" in data) data.version = 2;
        return JSON.stringify(data, null, 2);
    }

    // `snapshot` is the list that this run compared; what the user did since then is kept.
    async function apply(target, snapshot) {
        const base = signatures(snapshot);
        const before = seen;
        try {
            await applyItems((current) => {
                seen = signatures(itemsOf(target));
                return (mine = itemsOf(merge(base, current, target)));
            });
        } catch (error) {
            seen = before; // the drawing did not take the items
            throw error;
        }
    }

    function report(message) {
        if (reported) return;
        reported = true;
        persephone.notify(message, "error");
    }

    const reportSaveFailure = (error) => report(
        `Failed to save the Excalidraw library "${folder === null ? LIBRARY_FILENAME : filePath()}": ${describe(error)}. `
        + "Your changes are kept in this drawing and saving is tried again.",
    );

    function armRetry() {
        if (disposed || retryTimer !== undefined) return;
        retryTimer = setTimeout(() => {
            retryTimer = undefined;
            void requestSync();
        }, LIBRARY_RETRY_MS);
    }

    function dropWatch() {
        unwatch?.();
        unwatch = undefined;
        watchingFolder = false;
    }

    // Replaces the watch with one of `target` that syncs when the entry `name` in it changes.
    async function watchFor(target, name, current) {
        const watched = folder;
        const wanted = name.toLowerCase();
        let dispose;
        try {
            dispose = await persephone.watch(folderPath(target), (batch) => {
                if (watched !== folder) return;
                if (batch.ended) dropWatch();
                if (batch.ended || batch.rescan
                    || batch.changes.some((change) => nameOf(change.path).toLowerCase() === wanted)) {
                    void requestSync();
                }
            });
        } catch {
            return false; // it does not exist
        }
        if (disposed || current !== generation) {
            dispose();
            return false;
        }
        dropWatch();
        unwatch = dispose;
        return true;
    }

    // The folder is watched, not the file: a watch of a missing file is refused. While the folder is missing, its
    // parent is watched for it.
    async function ensureWatch(current) {
        if (watchingFolder) return;
        const watchFolder = async () => {
            if (await watchFor(folder, LIBRARY_FILENAME, current)) watchingFolder = true;
        };
        await watchFolder();
        if (watchingFolder || unwatch) return;
        // Tried again: the folder can have appeared before the parent's watch started.
        if (await watchFor(parentOf(folder), nameOf(folder), current)) await watchFolder();
    }

    async function sync() {
        const current = generation;
        const stale = () => disposed || current !== generation;

        const next = await resolveFolder();
        if (stale()) return;
        if (next.path !== folder) {
            dropWatch();
            if (folder !== null) {
                // Only items that were added here and never written go to the new folder.
                await applyItems((items) => (mine = items.filter((item) => !seen.has(item.id))));
            }
            folder = next.path;
            seen = new Map();
            lastEntries = [];
            reported = false;
        }
        configured = next.configured;
        await ensureWatch(current);

        for (let attempt = 1; !stale(); attempt++) {
            const read = await readLibrary();
            if (stale()) return;
            if (read.reason) {
                report(`The Excalidraw library "${filePath()}" cannot be read (${read.reason}). It is left unchanged. `
                    + "Items you add are saved when it can be read again; keep this drawing open.");
                armRetry();
                return;
            }
            // A file that disappears after it was read is not "all items removed".
            const theirs = read.text === null && seen.size > 0 ? lastEntries : read.entries;
            const snapshot = mine;
            if (!differs(snapshot, seen)) {
                lastEntries = theirs;
                if (differs(snapshot, signatures(itemsOf(theirs)))) await apply(theirs, snapshot);
                else seen = signatures(itemsOf(theirs));
                break;
            }
            const result = merge(seen, snapshot, theirs);
            try {
                await persephone.writeFile(filePath(), serialize(read.other, result), { expected: read.text });
            } catch (error) {
                if (error?.code === "conflict" && attempt < WRITE_ATTEMPTS) continue;
                if (stale()) return;
                reportSaveFailure(error);
                armRetry();
                return;
            }
            // At once, also when the folder changed meanwhile: these items are written. Only the drawing's own: the
            // others of `result` are not in the drawing until they are applied.
            seen = signatures(snapshot);
            lastEntries = result;
            if (stale()) return;
            await apply(result, snapshot);
            break;
        }
        if (stale()) return;
        reported = false;
        if (!unwatch) armRetry();
    }

    // One run at a time; requests made while one waits to start are one run.
    function requestSync() {
        if (queued || disposed) return chain;
        queued = true;
        chain = chain.then(async () => {
            queued = false;
            if (disposed) return;
            clearTimeout(retryTimer);
            retryTimer = undefined;
            try {
                await sync();
            } catch (error) {
                reportSaveFailure(error);
                armRetry();
            }
        });
        return chain;
    }

    return {
        /** Settles after the first read, readable or not. */
        start() {
            unsubscribeSettings = persephone.settings.onChange(({ id }) => {
                if (id !== "library-path") return;
                generation++; // a run in progress writes nothing more
                void requestSync();
            });
            return requestSync();
        },
        onLibraryChange(items) {
            mine = items;
            // No difference to the last list seen is the echo of our own update: never a write.
            if (differs(mine, seen)) void requestSync();
        },
        normalize,
        dispose() {
            disposed = true;
            clearTimeout(retryTimer);
            dropWatch();
            unsubscribeSettings?.();
        },
    };
}
