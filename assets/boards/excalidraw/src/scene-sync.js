// The one owner of the scene: what the drawing shows, what the host holds, and when one is written into the other.

export function createSceneSync({ persephone, serializeAsJSON, readScene, CaptureUpdateAction }) {
    // What the file keeps of appState: Excalidraw's own serializer decides, not a list here.
    const storedState = (appState) => serializeAsJSON([], appState, {}, "local");

    function fingerprint({ elements, appState, files }) {
        let part = "";
        const fileIds = [];
        for (const element of elements) {
            if (element.isDeleted) continue; // not stored: draw and undo is no change
            part += `${element.id}:${element.version}:${element.versionNonce};`;
            if (element.fileId && files?.[element.fileId]) fileIds.push(element.fileId);
        }
        return `${storedState(appState)}|${part}|${fileIds.sort().join(",")}`;
    }

    let scene = readScene("").scene;
    let excalidrawApi = null;
    let hostAttached = true;
    let saveTimer;
    let unsubscribe = () => {};
    // Of the last scene that was read or written: a change of the drawing is a difference from it.
    let lastFingerprint;
    // The translated reason why the content cannot be read; nothing is written while there is one.
    let blockedReason;
    const blockedListeners = [];
    let replacedBeforeReady = false;
    let resolveEditorReady;
    let editorReadySettled = false;
    const editorReady = new Promise((resolve) => { resolveEditorReady = resolve; });

    // Excalidraw applies `initialData` ASYNCHRONOUSLY, after it hands back the imperative
    // API. Treating the API callback as "ready" loses any programmatic insertion made in
    // between: the component commits `initialData` afterwards and wipes it. Measured on a
    // capability page - the image inserted at +33ms was gone by +111ms, and the board then
    // serialized the empty scene over the good content. The first `onChange` after adoption
    // is the earliest point at which the opening scene is committed, so gate on that. The
    // timer is a floor, not the mechanism: if a build ever stops firing that first change,
    // an intent waits a beat instead of hanging forever.
    function markReady() {
        if (editorReadySettled) return;
        editorReadySettled = true;
        resolveEditorReady();
    }

    function current() {
        if (!excalidrawApi) return scene;
        return {
            elements: excalidrawApi.getSceneElements(),
            appState: excalidrawApi.getAppState(),
            files: excalidrawApi.getFiles(),
        };
    }

    const serializeScene = () => serializeAsJSON(scene.elements, scene.appState, scene.files, "local");

    // The text of a save that still waits, taken out of its delay; nothing when none waits.
    function takeWaitingSave() {
        if (saveTimer === undefined) return undefined;
        cancelScheduledSave();
        return serializeScene();
    }

    function cancelScheduledSave() {
        if (saveTimer !== undefined) {
            clearTimeout(saveTimer);
            saveTimer = undefined;
        }
    }

    function setBlocked(reason) {
        if (reason === blockedReason) return;
        blockedReason = reason;
        for (const listener of blockedListeners) listener(reason);
    }

    function assertReadable() {
        if (blockedReason) throw new Error(blockedReason);
    }

    function show({ elements, appState, files }) {
        excalidrawApi.addFiles(Object.values(files));
        const stored = Object.keys(JSON.parse(storedState(appState)).appState);
        excalidrawApi.updateScene({
            elements,
            appState: Object.fromEntries(stored.map((key) => [key, appState[key]])), // never zoom, selection, theme
            captureUpdate: CaptureUpdateAction.NEVER,
        });
        excalidrawApi.history.clear(); // an older step would write old values over the new text
    }

    // The first content and every content from outside.
    function apply(text) {
        cancelScheduledSave(); // an edit that waited in the drawing is dropped: the document replaced it
        const result = readScene(text);
        if (result.error) {
            setBlocked(result.error);
            return;
        }
        scene = result.scene;
        lastFingerprint = fingerprint(scene);
        if (excalidrawApi) show(scene);
        setBlocked(undefined);
    }

    function onChange(elements, appState, files) {
        // Excalidraw has committed its opening scene by the time it reports the first
        // change, so this is where an intent may safely start drawing.
        if (excalidrawApi && !editorReadySettled) {
            markReady();
            // Content that arrived before this was overwritten by the older `initialData`.
            if (replacedBeforeReady && !blockedReason) {
                show(scene);
                return;
            }
        }
        if (blockedReason) return;
        scene = { elements, appState, files };
        const next = fingerprint(scene);
        if (next === lastFingerprint) return;
        lastFingerprint = next;
        cancelScheduledSave();
        saveTimer = setTimeout(() => {
            const text = takeWaitingSave();
            if (text !== undefined && hostAttached) persephone.host.setContent(text);
        }, 500);
    }

    function writeNow() {
        assertReadable();
        if (!hostAttached) throw new Error("The drawing board has no content host.");
        cancelScheduledSave();
        scene = current();
        lastFingerprint = fingerprint(scene);
        persephone.host.setContent(serializeScene());
    }

    return {
        // A board page can exist without a content host: the "New Excalidraw" creatable row
        // opens one standalone, and a capability intent will too. `persephone.host.getContent`
        // rejects in that case, and letting it reject here kills the module before anything
        // renders — which is a blank page, not a degraded one.
        async load() {
            let content = "";
            // Subscribed before the first read, so that no change falls between them.
            unsubscribe = persephone.host.onContentChange((nextContent) => {
                if (!editorReadySettled) replacedBeforeReady = true;
                apply(nextContent);
            });
            try {
                content = await persephone.host.getContent();
            } catch {
                hostAttached = false;
            }
            apply(content);
            if (hostAttached) persephone.host.onFlush(takeWaitingSave);
        },
        attach(api) {
            excalidrawApi = api; // the scene itself arrives as `initialData`
        },
        get api() {
            return excalidrawApi;
        },
        get scene() {
            return scene;
        },
        get blockedReason() {
            return blockedReason;
        },
        onBlockedChange(listener) {
            blockedListeners.push(listener);
        },
        assertReadable,
        current,
        onChange,
        writeNow,
        dispose() {
            cancelScheduledSave();
            unsubscribe();
        },
        ready: editorReady,
        markReady,
    };
}
