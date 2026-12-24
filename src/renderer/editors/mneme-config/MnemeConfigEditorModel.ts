import { EditorId } from "../../../shared/editor-ids";
import { EditorModel, type EditorStateBase } from "../base/EditorModel";
import type { EditorDescriptor } from "../../../shared/persistence";
import { TComponentState } from "../../core/state/state";
import { MemoryIcon } from "../../theme/icons";
import { MEMORY_ICON_COLOR } from "../../theme/palette-colors";
import type { McpConnectionStatus } from "../mcp-inspector/McpConnectionManager";
import { api } from "../../../ipc/renderer/api";
import ipcRendererEvents from "../../../ipc/renderer/renderer-events";
import { ui } from "../../api/ui";
import { fs } from "../../api/fs";
import { settings } from "../../api/settings/settings";
import { fpJoin, fpBasename } from "../../core/utils/file-path";
import { showProgress } from "../../uikit/Progress/progressModel";
import { mnemeStatusModel } from "../../api/mneme/mneme-status";
import { mnemeConnection } from "../../api/mneme/mneme-connection";
import { mnemeClient } from "../../api/mneme/mneme-client";
import { CoalescedRequest } from "../../core/utils/coalesced-request";
import {
    isDownloadActive,
    isModelReady,
    isStatusBusy,
    mnemeRootState,
} from "../../api/mneme/mneme-types";
import type { WikiStatus, WikiRootConfig, WikiReindexProgress, StaleIndexEntry } from "../../api/mneme/mneme-types";
import { errMessage } from "../../../shared/utils";
import { t, untranslated } from "../../../shared/i18n/t";
import { DialogButton, dialogButton } from "../../api/dialogs/dialog-buttons";

export interface MnemeConfigEditorState extends EditorStateBase {
    /** Live MCP connection state to the Mneme sidecar. */
    connectionStatus: McpConnectionStatus;
    errorMessage: string;
    /** Whether the sidecar is reported running by the main process. */
    running: boolean;
    url: string;
    /** Last `status` snapshot (null until first refresh). */
    status: WikiStatus | null;
    /** Per-root reindex progress, keyed by root name (and `__all__` for a
     *  whole-index reindex). Presence indicates an active reindex. */
    reindexProgress: Record<string, WikiReindexProgress>;
    /** Per-root include/ignore config (lazily loaded when Filters expand). */
    rootConfigs: Record<string, WikiRootConfig>;
    /** Per-root on-disk index inventory for the Index tab. */
    staleIndexes: Record<string, StaleIndexEntry[]>;
    /** Generic busy flag for a blocking refresh. */
    refreshing: boolean;
}
export const getDefaultMnemeConfigEditorState = (): MnemeConfigEditorState => ({
    id: crypto.randomUUID(),
    title: untranslated("Mneme"),
    modified: false,
    editor: EditorId.mnemeConfig,
    connectionStatus: "disconnected",
    errorMessage: "",
    running: false,
    url: "",
    status: null,
    reindexProgress: {},
    rootConfigs: {},
    staleIndexes: {},
    refreshing: false,
});

const REINDEX_ALL_KEY = "__all__";

export class MnemeConfigEditorModel extends EditorModel<MnemeConfigEditorState> {
    readonly editorId = EditorId.mnemeConfig;
    noLanguage = true;
    skipSave = true;

    private _statusSub: (() => void) | null = null;
    private _connSub: (() => void) | null = null;
    private _aborts: Record<string, AbortController> = {};

    /** Background-job status poll: while any root is indexing or the
     *  model is downloading, re-`status` on a timer so the editor shows
     *  live progress without holding the originating MCP call open. */
    private _pollTimer: ReturnType<typeof setInterval> | null = null;
    /** Keep polling until at least this time (ms epoch) even if status looks
     *  idle — covers the gap after add-root where the background pass is still
     *  walking the tree (phase `idle`) before it flips to `scanning`. */
    private _pollUntil = 0;
    private static readonly POLL_MS = 1500;
    private static readonly POLL_GRACE_MS = 30000;

    private readonly statusRequest = new CoalescedRequest<WikiStatus | null>(
        async () => {
            const client = mnemeConnection.getClient();
            if (!client) throw new Error("Mneme is not connected");
            return mnemeClient.status(client);
        },
        (status) => this.applyStatus(status),
        (err) => this.statusFailed(err),
    );
    /** Set while the user waits for a refresh; a background poll fails silently. */
    private notifyStatusFailure = false;
    private disposed = false;

    constructor(state: TComponentState<MnemeConfigEditorState>) {
        super(state);
        // Reuse the shared Mneme connection instead of opening a third MCP
        // session to the same loopback sidecar (which starved the connection pool and
        // hung status). The shared connection owns the lifecycle; the editor only
        // mirrors its status and issues tool calls through its client.
        this._connSub = mnemeConnection.onStatusChange((status, error) => {
            this.applyConnectionStatus(status, error);
        });
        // Seed from the current status — the editor can open after the shared
        // connection is already connected, so no fresh "connected" callback arrives.
        this.applyConnectionStatus(mnemeConnection.status, mnemeConnection.error);
        // Reflect sidecar running/url for display + manual reconnect/restart.
        void this.initConnection();
        this._statusSub = ipcRendererEvents.eMnemeStatusChanged.subscribe((s) => {
            this.applySidecarStatus(!!s.running, s.url || "");
        });
        this.own(this._statusSub);
    }

    private applyConnectionStatus(status: McpConnectionStatus, error?: string): void {
        this.state.update((s) => {
            s.connectionStatus = status;
            s.errorMessage = error || "";
        });
        if (status === "connected") {
            void this.refreshStatus();
        } else if (status === "disconnected" || status === "error") {
            this.statusRequest.cancel();
            this.stopPolling();
            this.state.update((s) => {
                s.status = null;
                s.reindexProgress = {};
                s.rootConfigs = {};
                s.staleIndexes = {};
            });
        }
    }

    private async initConnection(): Promise<void> {
        try {
            const s = await api.getMnemeStatus();
            this.applySidecarStatus(!!s.running, s.url || "");
        } catch (err) {
            this.state.update((st) => {
                st.errorMessage = errMessage(err);
            });
        }
    }

    private applySidecarStatus(running: boolean, url: string): void {
        // Only mirror sidecar running/url for display. The shared mnemeConnection
        // owns connecting/disconnecting (driven by the same sidecar IPC + the
        // mneme.enabled setting); our connectionStatus follows via onStatusChange.
        this.state.update((s) => {
            s.running = running;
            s.url = url;
        });
    }

    /** Reconnect after a manual stop/start or transient drop. */
    reconnect = async (): Promise<void> => {
        const s = await api.getMnemeStatus();
        this.applySidecarStatus(!!s.running, s.url || "");
        await mnemeConnection.reconnect();
    };

    /** "Start Mneme" on the stopped page. While `mneme.enabled` is off, turning it on is the start:
     *  the setting effect launches the sidecar and reports the result, and the shared connection
     *  follows the setting (US-2241). While it is on, the sidecar has stopped, so restart it. */
    startMneme = async (): Promise<void> => {
        if (!settings.get("mneme.enabled")) {
            settings.set("mneme.enabled", true);
            return;
        }
        await this.restartMneme();
    };

    /** Restart the Mneme sidecar process (recovers from a wedged MCP session or
     *  a crash) and reconnect. */
    restartMneme = async (): Promise<void> => {
        try {
            const port = settings.get("mneme.port") as number | undefined;
            const status = await showProgress(api.restartMneme(port), "Restarting Mneme…");
            this.applySidecarStatus(!!status.running, status.url || "");
            // The restarted sidecar has a fresh MCP session; force the shared
            // connection to drop the dead one and reconnect immediately.
            await mnemeConnection.reconnect();
            mnemeStatusModel.refresh();
            if (status.running) {
                ui.notify(t("mneme.restartSucceeded", { product: untranslated("Mneme") }), "success");
            } else {
                ui.notify(t("mneme.restartFailed", { product: untranslated("Mneme"), error: status.error ?? "unknown error" }), "error");
            }
        } catch (err) {
            ui.notify(t("mneme.restartFailedShort", { error: errMessage(err) }), "error");
        }
    };

    /** Open the Mneme sidecar log (`<userData>/data/mneme/mneme.log`) in a new
     *  page. The open pipeline picks Monaco + the log language from the `.log`
     *  extension; a missing file surfaces a notification and opens nothing. */
    openLog = async (): Promise<void> => {
        const dataFolder = await api.getDataFolder();
        const logPath = fpJoin(dataFolder, "mneme", "mneme.log");
        const { app } = await import("../../api/app");
        const { createLinkData } = await import("../../../shared/link-data");
        await app.events.openRawLink.sendAsync(createLinkData(logPath));
    };

    /** Open the MCP Inspector pre-connected to the Mneme MCP server. */
    openInMcpInspector = async (): Promise<void> => {
        const url = this.state.get().url || (await api.getMnemeStatus()).url;
        if (!url) return;
        const { pages } = await import("../../api/pages");
        await pages.showMcpInspectorPage({ url, name: "Mneme", autoConnect: true });
    };

    /** Open the Mneme Root (Search) editor for a root, by its on-disk folder.
     *  Reuses the Explorer's `mneme-folder://` open flow (opens a new page; the
     *  root editor's per-root singleton dedupes if it is already open). */
    openRoot = async (rootFolder: string): Promise<void> => {
        const { app } = await import("../../api/app");
        const { createLinkData } = await import("../../../shared/link-data");
        const { encodeMnemeFolderLink } = await import("../../content/mneme-folder-link");
        await app.events.openRawLink.sendAsync(createLinkData(encodeMnemeFolderLink(rootFolder)));
    };

    /** Open the root's folder in the OS file explorer (`shell.openPath`, via `fs.showFolder`). */
    showRootInExplorer = (rootFolder: string): void => {
        fs.showFolder(rootFolder);
    };

    /** Fetch `status`. `silent` (used by the background poll) skips the
     *  `refreshing` flag so the timer-driven refresh doesn't flicker the UI. */
    refreshStatus = async (silent = false): Promise<void> => {
        if (this.disposed || !mnemeConnection.getClient()) return;
        if (silent) return this.statusRequest.run();
        this.state.update((s) => { s.refreshing = true; });
        this.notifyStatusFailure = true;
        try {
            await this.statusRequest.run();
        } finally {
            this.notifyStatusFailure = false;
            this.state.update((s) => { s.refreshing = false; });
        }
    };

    private applyStatus(status: WikiStatus | null): void {
        const previous = this.state.get().status;
        this.state.update((s) => { s.status = status; });
        // A finished download is followed by the check and load of the model: keep polling to show them.
        if (isDownloadActive(previous?.model?.download) && !isDownloadActive(status?.model?.download)) {
            this._pollUntil = Date.now() + MnemeConfigEditorModel.POLL_GRACE_MS;
        }
        // The header indicator would otherwise wait for its own poll.
        if (isModelReady(previous) !== isModelReady(status)) mnemeStatusModel.refresh();
        this.syncPolling();
    }

    private statusFailed(err: unknown): void {
        // A request cut off because Mneme was stopped or disconnected meanwhile is not a failure.
        const stillConnected = !!mnemeConnection.getClient() && mnemeConnection.status === "connected";
        if (this.notifyStatusFailure && stillConnected) {
            ui.notify(t("mneme.statusFailed", { product: untranslated("Mneme"), error: errMessage(err) }), "error");
        }
    }

    /** Force the poll loop to run for a grace window after kicking off a
     *  background job (add-root / model download), before its progress shows. */
    private kickPolling(): void {
        this._pollUntil = Date.now() + MnemeConfigEditorModel.POLL_GRACE_MS;
        this.startPolling();
    }

    /** Start/stop the poll loop based on whether a background job is active (or
     *  a recent kick's grace window is still open). Called after every status
     *  refresh so the loop self-terminates when everything goes idle. */
    private syncPolling(): void {
        const connected = this.state.get().connectionStatus === "connected";
        const busy = isStatusBusy(this.state.get().status) || Date.now() < this._pollUntil;
        if (connected && busy) {
            this.startPolling();
        } else {
            this.stopPolling();
        }
    }

    private startPolling(): void {
        if (this._pollTimer || this.disposed) return;
        this._pollTimer = setInterval(() => { void this.pollTick(); }, MnemeConfigEditorModel.POLL_MS);
    }

    private stopPolling(): void {
        if (this._pollTimer) {
            clearInterval(this._pollTimer);
            this._pollTimer = null;
        }
    }

    private async pollTick(): Promise<void> {
        if (this.state.get().connectionStatus !== "connected" || !mnemeConnection.getClient()) {
            this.stopPolling();
            return;
        }
        if (this.statusRequest.busy) return;
        await this.refreshStatus(true); // sets status, then syncPolling() decides continue/stop
    }

    addRoot = async (): Promise<void> => {
        const picked = await fs.showFolderDialog({ title: t("mneme.addWikiRootFolder") });
        const folder = picked?.[0];
        if (!folder) return;

        // Mneme derives the root name from the folder's last segment, which
        // collides for same-named folders (…/personal/wiki vs …/work/wiki) and
        // is then rejected as a duplicate. Prompt for a unique name.
        const { showInputDialog } = await import("../../api/dialogs/InputDialog");
        const res = await showInputDialog({
            title: t("mneme.addRootTitle"),
            message: t("mneme.rootNameHint"),
            value: fpBasename(folder),
            selectAll: true,
            buttons: [dialogButton(DialogButton.add), dialogButton(DialogButton.cancel)],
            defaultButton: DialogButton.add,
        });
        if (!res || res.button !== DialogButton.add) return;
        const name = res.value.trim();
        if (!name) return;
        if (/[\s/\\]/.test(name)) {
            ui.notify(t("mneme.rootNameInvalid"), "error");
            return;
        }

        const client = mnemeConnection.getClient();
        if (!client) return;
        try {
            // Returns immediately — Mneme indexes the new root in the background
            // Poll status so the per-root progress bar fills in.
            await mnemeClient.addRoot(client, folder, name);
            await this.refreshStatus();
            mnemeStatusModel.refresh();
            this.kickPolling();
            ui.notify(t("mneme.rootAdded"), "success");
        } catch (err) {
            ui.notify(t("mneme.rootAddFailed", { error: errMessage(err) }), "error");
        }
    };

    removeRoot = async (root: string): Promise<void> => {
        const choice = await this.confirm(
            t("mneme.removeRootTitle"),
            t("mneme.removeRootMessage", { root }),
            "Remove",
        );
        if (!choice) return;
        const client = mnemeConnection.getClient();
        if (!client) return;
        try {
            await mnemeClient.removeRoot(client, root);
            await this.refreshStatus();
            ui.notify(t("mneme.rootRemoved", { root }), "success");
        } catch (err) {
            ui.notify(t("mneme.rootRemoveFailed", { error: errMessage(err) }), "error");
        }
    };

    /** Reindex a root (`root` = its name) or the whole index (`root` omitted). */
    reindex = async (root?: string): Promise<void> => {
        const client = mnemeConnection.getClient();
        if (!client) return;
        const key = root ?? REINDEX_ALL_KEY;
        if (this._aborts[key]) return; // already running
        const abort = new AbortController();
        this._aborts[key] = abort;
        this.setProgress(key, { phase: "scanning", processed: 0, total: 0 });
        try {
            await mnemeClient.reindex(client, root, abort.signal, (p) => {
                const target = p.rootName ?? key;
                // In a reindex of all roots, a finished root's row goes while the others go on.
                if (!root && p.phase === "done" && p.rootName) {
                    this.clearProgress(p.rootName);
                    return;
                }
                this.setProgress(target, {
                    phase: p.phase || "embedding",
                    processed: p.progress ?? 0,
                    total: p.total ?? 0,
                });
            });
            await this.refreshStatus();
            mnemeStatusModel.refresh();
            ui.notify(root ? t("mneme.reindexedRoot", { root }) : t("mneme.reindexComplete"), "success");
        } catch (err) {
            if (this.disposed) return;
            const aborted = abort.signal.aborted;
            if (aborted) {
                ui.notify(t("mneme.reindexCancelled"), "info");
                await this.refreshStatus();
            } else {
                ui.notify(t("mneme.reindexFailed", { error: errMessage(err) }), "error");
                await this.refreshStatus();
            }
        } finally {
            delete this._aborts[key];
            this.clearProgress(key);
            // Clear any per-root progress rows raised by a reindex-all run.
            if (key === REINDEX_ALL_KEY) {
                this.state.update((s) => { s.reindexProgress = {}; });
            }
        }
    };

    cancelReindex = (root?: string): void => {
        const key = root ?? REINDEX_ALL_KEY;
        // A root of a reindex of all roots has no request of its own: it ends the whole one.
        (this._aborts[key] ?? this._aborts[REINDEX_ALL_KEY])?.abort();
    };

    private setProgress(key: string, p: WikiReindexProgress): void {
        this.state.update((s) => { s.reindexProgress = { ...s.reindexProgress, [key]: p }; });
    }
    private clearProgress(key: string): void {
        this.state.update((s) => {
            const next = { ...s.reindexProgress };
            delete next[key];
            s.reindexProgress = next;
        });
    }

    // ── Per-root filters (`root_config`) ──────────────────────

    getRootConfig = async (root: string): Promise<void> => {
        const client = mnemeConnection.getClient();
        if (!client) return;
        try {
            const cfg = await mnemeClient.rootConfig(client, root);
            if (cfg) {
                this.state.update((s) => { s.rootConfigs = { ...s.rootConfigs, [root]: cfg }; });
            }
        } catch (err) {
            ui.notify(t("mneme.filtersReadFailed", { error: errMessage(err) }), "error");
        }
    };

    setRootConfig = async (root: string, include: string[], ignore: string[]): Promise<void> => {
        const client = mnemeConnection.getClient();
        if (!client) return;
        try {
            // Returns immediately — Mneme reindexes the root in the background
            // Poll status so the per-root progress bar fills in.
            const cfg = await mnemeClient.rootConfig(client, root, { include, ignore });
            if (cfg) {
                this.state.update((s) => { s.rootConfigs = { ...s.rootConfigs, [root]: cfg }; });
            }
            await this.refreshStatus();
            mnemeStatusModel.refresh();
            this.kickPolling();
            ui.notify(t("mneme.filtersApplied"), "success");
        } catch (err) {
            ui.notify(t("mneme.filtersApplyFailed", { error: errMessage(err) }), "error");
        }
    };

    // ── Model ─────────────────────────────────────────────────────────────

    updateModel = async (): Promise<void> => {
        const client = mnemeConnection.getClient();
        if (!client) return;
        try {
            // Returns immediately — Mneme downloads in the background.
            // Poll status so the Model panel's download bar fills in.
            await mnemeClient.modelUpdate(client);
            await this.refreshStatus();
            mnemeStatusModel.refresh();
            this.kickPolling();
            const dl = this.state.get().status?.model?.download?.phase;
            if (dl === "downloading" || dl === "verifying") {
                ui.notify(t("mneme.modelDownloadStarted"), "info");
            } else if (this.modelReady) {
                ui.notify(t("mneme.modelUpToDate"), "success");
            }
        } catch (err) {
            ui.notify(t("mneme.modelUpdateFailed", { error: errMessage(err) }), "error");
        }
    };

    // ── Index inventory (app.fs walk + index_delete) ─────────────────

    loadIndexInventory = async (): Promise<void> => {
        const status = this.state.get().status;
        if (!status) return;
        const result: Record<string, StaleIndexEntry[]> = {};
        for (const root of status.roots) {
            // Not ready: do not walk a dead share, and no index can be told from the active one.
            result[root.name] = mnemeRootState(root) === "ready"
                ? await mnemeClient.walkRootIndexes(root.folder, root.indexPath)
                : [];
        }
        this.state.update((s) => { s.staleIndexes = result; });
    };

    deleteIndex = async (root: string, modelId: string, schemaVer: number): Promise<void> => {
        const choice = await this.confirm(
            t("mneme.deleteIndexTitle"),
            t("mneme.deleteIndexMessage", { model: modelId, version: schemaVer, root }),
            "Delete",
        );
        if (!choice) return;
        const client = mnemeConnection.getClient();
        if (!client) return;
        try {
            await mnemeClient.deleteIndex(client, root, modelId, schemaVer);
            await this.loadIndexInventory();
            ui.notify(t("mneme.indexDeleted"), "success");
        } catch (err) {
            ui.notify(t("mneme.indexDeleteFailed", { error: errMessage(err) }), "error");
        }
    };

    // ── Helpers ───────────────────────────────────────────────────────────

    private async confirm(title: string, message: string, confirmLabel: string): Promise<boolean> {
        const { showConfirmationDialog } = await import("../../api/dialogs/ConfirmationDialog");
        const choice = await showConfirmationDialog({
            title,
            message,
            buttons: [dialogButton(confirmLabel), dialogButton(DialogButton.cancel)],
        });
        return choice === confirmLabel;
    }

    get modelReady(): boolean {
        return isModelReady(this.state.get().status);
    }

    /** Persist only stable fields — runtime/connection state is re-derived on
     *  open, so reset it to avoid restoring a phantom snapshot or in-flight
     *  reindex progress. */
    getRestoreData(): EditorDescriptor {
        const s = this.state.get();
        return {
            editorId: this.editorId,
            id: s.id,
            state: {
                ...s,
                connectionStatus: "disconnected",
                errorMessage: "",
                running: false,
                status: null,
                reindexProgress: {},
                rootConfigs: {},
                staleIndexes: {},
                refreshing: false,
            } as unknown as Record<string, unknown>,
        };
    }

    // Warm green icon accent (a fixed icon color, like the browser-profile colors),
    // shared by the page tab and the Tools & Editors sidebar entry.
    getIconElement = (): SVGElement | undefined => MemoryIcon.createElement({ color: MEMORY_ICON_COLOR });

    async dispose(): Promise<void> {
        this.disposed = true;
        this.statusRequest.cancel();
        this.stopPolling();
        this._connSub?.();
        this._connSub = null;
        for (const a of Object.values(this._aborts)) a.abort();
        // Do NOT dispose mnemeConnection — it's shared (providers + the health prober).
        await super.dispose();
    }
}
