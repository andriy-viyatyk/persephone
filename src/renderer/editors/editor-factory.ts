import { EditorId } from "../../shared/editor-ids";
import type { EditorModelInstance } from "./base/EditorModel";
import { TextFileModel, newTextFileModel } from "./content-host/TextFileModel";
import { MonacoEditor, defaultMonacoEditorState } from "./monaco/MonacoEditor";
import { TextHostEditorModel } from "./base/TextHostEditorModel";
import { TComponentState } from "../core/state/state";
import { editorRegistry, isExplicitHostTarget } from "./base/editorRegistry";
import { resolveBoardEditorId } from "../api/boards/custom-editor-registry";
import { editorCatalog } from "./base/editor-catalog";
import { restoreOpenedEditor } from "./base/host-transfer";
import { parseBoardEditorId } from "../../shared/board/board-editor-id";
import { fpBasename, fpExtname } from "../core/utils/file-path";
import { getLanguageByExtension } from "../core/utils/language-mapping";
import { editorCache } from "../api/editor-cache";
import type { IContentPipe } from "../api/types/io.pipe";

export interface EditorSelectionOptions {
    forceText?: boolean;
    selectPreview?: boolean;
    /** The page will be session only: the editor's cache is memory-only from the first write on. */
    sessionOnly?: boolean;
}

/** A session-only editor keeps its cache in memory; call before anything that can write. */
function keepOffDisk(editor: EditorModelInstance, sessionOnly: boolean | undefined): void {
    if (!sessionOnly) return;
    editorCache.keepInMemory(editor.id);
    const hostId = editor.contentHost?.state.get().id;
    if (hostId) editorCache.keepInMemory(hostId);
}

/** Wrap a host without running the load hook; only for callers that always call `restore()`. */
function wrapContentHost(host: TextFileModel): EditorModelInstance {
    const state = host.state.get();
    const targetEditorId = state.editor || EditorId.monaco;
    const id = state.id || crypto.randomUUID();
    if (targetEditorId === EditorId.monaco) {
        const monaco = new MonacoEditor(
            new TComponentState({ ...defaultMonacoEditorState, id }),
        );
        monaco.adoptHost(host);
        return monaco;
    }

    const editor = editorRegistry.createEditorSync(targetEditorId, id);
    if (!(editor instanceof TextHostEditorModel)) {
        throw new Error(`Editor "${targetEditorId}" does not wrap a text host.`);
    }
    editor.adoptHost(host);
    return editor;
}

/** Build an editor around a host that will not be restored through the editor. */
export function createEditorFromContentHost(host: TextFileModel): EditorModelInstance {
    const editor = wrapContentHost(host);
    if (editor instanceof TextHostEditorModel) editor.bootstrapFromHost();
    return editor;
}

/** Resolve the class that should wrap a content host before constructing it. */
function resolveContentEditorId(
    filePath: string | undefined,
    target: string | undefined,
    options: EditorSelectionOptions,
): string {
    // The host default, as `newTextFileModel` sets it: built-in matches only, never a board id.
    const naturalId = editorRegistry.resolveId(filePath) ?? EditorId.monaco;
    if (options.forceText) return EditorId.monaco;
    if (target && isExplicitHostTarget(target, filePath ?? "")) return target;
    if (options.selectPreview && filePath) {
        const languageId = getLanguageByExtension(fpExtname(filePath).toLowerCase())?.id ?? "plaintext";
        return editorRegistry.getPreviewEditor(languageId, filePath) ?? naturalId;
    }
    return naturalId;
}

/** Construct an editor by the natural file match, falling back to Monaco. */
async function newEditorModel(
    filePath?: string,
    options: EditorSelectionOptions = {},
): Promise<EditorModelInstance> {
    return buildEditorById(editorCatalog.resolveFile(filePath) ?? EditorId.monaco, filePath, undefined, options);
}

/** Construct an editor for an explicit target. */
async function newEditorModelByTarget(
    filePath: string,
    target: string,
    options: EditorSelectionOptions = {},
): Promise<EditorModelInstance> {
    return buildEditorById(target, filePath, undefined, options);
}

/** Construct an editor for an editor id + optional file path. */
export async function buildEditorById(
    editorId: string,
    filePath?: string,
    folderPath?: string,
    options: EditorSelectionOptions = {},
): Promise<EditorModelInstance> {
    const editor = await constructEditorById(editorId, filePath, folderPath, options);
    keepOffDisk(editor, options.sessionOnly);
    return editor;
}

async function constructEditorById(
    editorId: string,
    filePath: string | undefined,
    folderPath: string | undefined,
    options: EditorSelectionOptions,
): Promise<EditorModelInstance> {
    editorId = await resolveBoardEditorId(editorId);
    const boardRoot = parseBoardEditorId(editorId);
    if (boardRoot !== null) {
        const { createBoardEditor } = await import("./board");
        return createBoardEditor(folderPath !== undefined
            ? { kind: "folder", boardRoot, folderPath }
            : { kind: "file", boardRoot, filePath, host: "new" });
    }

    const definition = editorRegistry.getById(editorId);
    if (!definition || definition.hasContentHost) {
        const host = newTextFileModel(filePath);
        host.state.update((state) => {
            state.editor = resolveContentEditorId(filePath, editorId, options) as typeof state.editor;
        });
        return wrapContentHost(host);
    }

    const module = await editorRegistry.getModule(editorId);
    if (module.newEditorModel) return module.newEditorModel(filePath);

    const host = newTextFileModel(filePath);
    host.state.update((state) => {
        state.editor = resolveContentEditorId(filePath, editorId, options) as typeof state.editor;
    });
    return wrapContentHost(host);
}

/** Construct without restoring, for callers that must defer restore. */
export async function constructEditorFromFile(
    filePath: string,
    pipe?: IContentPipe,
    target?: string,
    title?: string,
    options: EditorSelectionOptions = {},
): Promise<EditorModelInstance> {
    const editor = target
        ? await newEditorModelByTarget(filePath, target, options)
        : await newEditorModel(filePath, options);
    const host = editor.contentHost;
    if (pipe) {
        if (host) host.setPipe(pipe);
        else editor.pipe = pipe;
    }
    (host ?? editor).state.update((state) => { state.language = ""; });
    const shouldSeedDefaultTitle = editor.deferRestoreOnOpen;
    const seededTitle = title || (shouldSeedDefaultTitle ? fpBasename(filePath) : undefined);
    if (seededTitle) {
        editor.state.update((state) => { state.title = seededTitle; });
        if (host) host.state.update((state) => { state.title = seededTitle; });
    }
    return editor;
}

export async function createEditorFromFile(
    filePath: string,
    pipe?: IContentPipe,
    target?: string,
    title?: string,
    options: EditorSelectionOptions = {},
): Promise<EditorModelInstance> {
    const editor = await constructEditorFromFile(filePath, pipe, target, title, options);
    return restoreOpenedEditor(editor);
}

/** Construct and restore a trusted board for a claimed folder. */
export async function createEditorFromFolder(
    editorId: string,
    folderPath: string,
    options: EditorSelectionOptions = {},
): Promise<EditorModelInstance> {
    if (parseBoardEditorId(editorId) === null) {
        throw new Error(`Invalid folder board editor id: ${editorId}`);
    }
    const editor = await buildEditorById(editorId, undefined, folderPath, options);
    await editor.restore();
    return editor;
}

/** A registry editor without a file or host (image viewer and the like), marked before its restore. */
export async function createPageEditor(
    editorId: string,
    options: { sessionOnly?: boolean } = {},
): Promise<EditorModelInstance> {
    const editor = await editorRegistry.createEditor(editorId);
    keepOffDisk(editor, options.sessionOnly);
    return editor;
}

/** A new text page: host, settings, mark, content, restore, editor. */
export function newTextPageEditor(options: {
    sessionOnly?: boolean;
    /** Initial host state (title, language, editor, a fixed id). */
    state?: Parameters<TextFileModel["state"]["update"]>[0];
    /** Writes content or a password; runs after the mark. */
    fill?: (host: TextFileModel) => void;
} = {}): { host: TextFileModel; editor: EditorModelInstance; restored: Promise<void> } {
    const host = newTextFileModel("");
    if (options.state) host.state.update(options.state);
    if (options.sessionOnly) editorCache.keepInMemory(host.state.get().id);
    options.fill?.(host);
    const restored = host.restore();
    const editor = createEditorFromContentHost(host);
    return { host, editor, restored };
}
