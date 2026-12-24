import { EditorFacadeBase } from "./EditorFacadeBase";
import type {
    IMnemeConfigEditor,
    IMnemeModelDownload,
    IMnemeModelFile,
    IMnemeModelStatus,
    IMnemeReindexProgress,
    IMnemeRootConfig,
    IMnemeRootStatus,
} from "../../api/types/mneme-config-editor";
import type { IAiElementDeclaration, IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import type { MnemeConfigEditorModel } from "../../editors/mneme-config/MnemeConfigEditorModel";
import type {
    WikiModelDownload,
    WikiModelFile,
    WikiModelStatus,
    WikiReindexProgress,
    WikiRootConfig,
    WikiRootStatus,
} from "../../api/mneme/mneme-types";
import { mnemeRootState } from "../../api/mneme/mneme-types";

const MNEME_CONFIG_ELEMENTS: readonly IAiElementDeclaration[] = [
    { name: "mneme-start", purpose: "Start Mneme (also turns on mneme.enabled).", where: "center, while stopped" },
    { name: "mneme-open-settings", purpose: "Open Mneme settings.", where: "center, beside Start Mneme" },
    { name: "mneme-open-mcp-inspector", purpose: "Open the Mneme MCP Inspector.", where: "status bar, right" },
    { name: "mneme-open-log", purpose: "Open the Mneme log.", where: "status bar, far right" },
    { name: "mneme-restart", purpose: "Restart Mneme.", where: "status bar, left, when disconnected" },
    { name: "mneme-add-root", purpose: "Add root (native folder picker).", where: "Roots header, right" },
    { name: "mneme-reindex-all", purpose: "Reindex all roots.", where: "Roots header, beside Add root" },
    { name: "mneme-update-model", purpose: "Update the embedding model.", where: "Embedding model header, right" },
];

const MNEME_CONFIG_MEMBERS: readonly IAiMember[] = [
    { name: "running", kind: "property", summary: "Whether the Mneme process is running." },
    { name: "url", kind: "property", summary: "Mneme endpoint (no credentials), or undefined." },
    { name: "connectionStatus", kind: "property", summary: "Mneme MCP connection status." },
    { name: "errorMessage", kind: "property", summary: "Connection error, or undefined." },
    { name: "roots", kind: "property", summary: "Registered roots: state (ready/opening/noIndex/unavailable), error (the reason), document count, index status, reindex.error (last problem of a pass)." },
    { name: "model", kind: "property", summary: "Embedding-model status and files (engine, engineError), or undefined." },
    { name: "modelReady", kind: "property", summary: "Whether the model is complete and its engine has not failed." },
    { name: "reindexProgress", kind: "property", summary: "Active reindex progress by root." },
    { name: "rootConfigs", kind: "property", summary: "Loaded include/ignore configs by root (see getRootConfig)." },
    { name: "refreshing", kind: "property", summary: "Whether a status refresh is running." },
    { name: "refresh", kind: "method", signature: "refresh()", summary: "Refresh the status." },
    { name: "restart", kind: "method", signature: "restart()", summary: "Restart Mneme and reconnect.", caution: "restarts the Mneme process" },
    { name: "removeRoot", kind: "method", signature: "removeRoot(root)", summary: "Unregister a root and drop its index after the user confirms.", caution: "deletes the root's index; waits for the user's confirmation" },
    { name: "reindex", kind: "method", signature: "reindex(root?)", summary: "Rebuild one root's index, or all.", caution: "long-running indexing" },
    { name: "getRootConfig", kind: "method", signature: "getRootConfig(root)", summary: "Load a root's include/ignore into rootConfigs." },
    { name: "setRootConfig", kind: "method", signature: "setRootConfig(root, include: string[], ignore: string[])", summary: "Write a root's include/ignore lists.", caution: "persists the config and reindexes" },
    { name: "updateModel", kind: "method", signature: "updateModel()", summary: "Update the embedding-model cache.", caution: "downloads model files" },
];

// Add root stays explained: agents looked for an addRoot member (feedback log, EPIC-188 / US-2075).
const MNEME_CONFIG_HELP = `roots, model, modelReady, reindexProgress and rootConfigs are undefined until the first status arrives.
There is no addRoot: mneme-add-root opens a native folder picker (not a dialogs[0] entry). Documents are read and written
through the Mneme MCP server; the Mneme tree is page.panels["mneme-tree"].
removeRoot works in every state; reindex(root) retries a root that is not ready and fails with the reason.`;

export class MnemeConfigEditorFacade extends EditorFacadeBase<MnemeConfigEditorModel> implements IAiVisible, IMnemeConfigEditor {
    constructor(
        private readonly editor: MnemeConfigEditorModel,
        readonly id: "mneme-config",
        readonly name: string,
    ) {
        super(id, name);
        this.setEditor(editor);
    }

    get aiVision(): IAiVisionDescriptor {
        return this.describeEditor({
            kind: "MnemeConfigEditor",
            summary: "Mneme configuration: service status, roots, indexing and the embedding model.",
            members: MNEME_CONFIG_MEMBERS,
            identitySummaries: { id: "Editor id: mneme-config.", name: "Editor display name." },
            identityIndex: 0,
            help: MNEME_CONFIG_HELP,
            elements: MNEME_CONFIG_ELEMENTS,
            highlightOptions: { all: true },
            summarize: () => ({
                kind: "MnemeConfigEditor",
                id: this.id,
                name: this.name,
                running: this.running,
                connectionStatus: this.connectionStatus,
                ...(this.url !== undefined ? { url: this.url } : {}),
                ...(this.errorMessage !== undefined ? { errorMessage: this.errorMessage } : {}),
                refreshing: this.refreshing,
            }),
        });
    }

    get running(): boolean { return this.editor.state.get().running; }

    get url(): string | undefined { return this.editor.state.get().url || undefined; }

    get connectionStatus() { return this.editor.state.get().connectionStatus; }

    get errorMessage(): string | undefined { return this.editor.state.get().errorMessage || undefined; }

    get roots(): readonly IMnemeRootStatus[] | undefined {
        const status = this.editor.state.get().status;
        return status ? status.roots.map(copyRootStatus) : undefined;
    }

    get model(): IMnemeModelStatus | undefined {
        const model = this.editor.state.get().status?.model;
        return model ? copyModelStatus(model) : undefined;
    }

    get modelReady(): boolean | undefined {
        return this.editor.state.get().status ? this.editor.modelReady : undefined;
    }

    get reindexProgress(): Readonly<Record<string, IMnemeReindexProgress>> | undefined {
        const state = this.editor.state.get();
        return state.status ? copyProgressMap(state.reindexProgress) : undefined;
    }

    get rootConfigs(): Readonly<Record<string, IMnemeRootConfig>> | undefined {
        const state = this.editor.state.get();
        return state.status ? copyConfigMap(state.rootConfigs) : undefined;
    }

    get refreshing(): boolean { return this.editor.state.get().refreshing; }

    refresh(): Promise<void> { return this.editor.refreshStatus(); }

    restart(): Promise<void> { return this.editor.restartMneme(); }

    removeRoot(root: string): Promise<void> { return this.editor.removeRoot(root); }

    reindex(root?: string): Promise<void> { return this.editor.reindex(root); }

    getRootConfig(root: string): Promise<void> { return this.editor.getRootConfig(root); }

    setRootConfig(root: string, include: string[], ignore: string[]): Promise<void> {
        return this.editor.setRootConfig(root, include, ignore);
    }

    updateModel(): Promise<void> { return this.editor.updateModel(); }
}

function copyRootStatus(root: WikiRootStatus): IMnemeRootStatus {
    return {
        name: root.name,
        folder: root.folder,
        docCount: root.docCount,
        model: root.model,
        precision: root.precision,
        schemaVer: root.schemaVer,
        indexPath: root.indexPath,
        indexBytes: root.indexBytes,
        state: mnemeRootState(root),
        ...(root.error ? { error: root.error } : {}),
        ...(root.reindex ? { reindex: copyReindexProgress(root.reindex) } : {}),
    };
}

function copyReindexProgress(progress: WikiReindexProgress): IMnemeReindexProgress {
    return {
        phase: progress.phase,
        processed: progress.processed,
        total: progress.total,
        ...(progress.errors !== undefined ? { errors: progress.errors } : {}),
        ...(progress.error ? { error: progress.error } : {}),
    };
}

function copyModelStatus(model: WikiModelStatus): IMnemeModelStatus {
    return {
        name: model.name,
        precision: model.precision,
        version: model.version,
        dir: model.dir,
        complete: model.complete,
        files: model.files.map(copyModelFile),
        ...(model.download ? { download: copyModelDownload(model.download) } : {}),
        ...(model.engine ? { engine: model.engine } : {}),
        ...(model.engineError ? { engineError: model.engineError } : {}),
    };
}

function copyModelFile(file: WikiModelFile): IMnemeModelFile {
    return { filename: file.filename, present: file.present, verified: file.verified, bytes: file.bytes };
}

function copyModelDownload(download: WikiModelDownload): IMnemeModelDownload {
    return {
        phase: download.phase,
        bytesDone: download.bytesDone,
        bytesTotal: download.bytesTotal,
        ...(download.error ? { error: download.error } : {}),
    };
}

function copyProgressMap(progress: Record<string, WikiReindexProgress>): Readonly<Record<string, IMnemeReindexProgress>> {
    return Object.fromEntries(Object.entries(progress).map(([root, value]) => [root, copyReindexProgress(value)]));
}

function copyConfigMap(configs: Record<string, WikiRootConfig>): Readonly<Record<string, IMnemeRootConfig>> {
    return Object.fromEntries(Object.entries(configs).map(([root, value]) => [root, copyRootConfig(value)]));
}

function copyRootConfig(config: WikiRootConfig): IMnemeRootConfig {
    return {
        name: config.name,
        folder: config.folder,
        include: [...config.include],
        ignore: [...config.ignore],
    };
}
