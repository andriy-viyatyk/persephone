import { EditorId } from "../../../shared/editor-ids";
import { EditorModel, type EditorStateBase, type RestoreData } from "../base/EditorModel";
import { MemoryIcon } from "../../theme/icons";
import { MEMORY_ICON_COLOR } from "../../theme/palette-colors";
import type { IPageHost } from "../../api/pages/IPageHost";
import type { EditorDescriptor } from "../../../shared/persistence";
import type { TreeProviderViewSavedState } from "../../components/tree-provider/TreeProviderViewModel";
import { mnemeConnection } from "../../api/mneme/mneme-connection";
import { mnemeClient } from "../../api/mneme/mneme-client";
import { mnemeRootState } from "../../api/mneme/mneme-types";
import type { WikiRootState, WikiSearchHit } from "../../api/mneme/mneme-types";
import { decodeMnemeFolderLink } from "../../content/mneme-folder-link";
import type { MnemeTreeProvider } from "../../content/tree-providers/MnemeTreeProvider";
import { createTreeProvider } from "../../content/tree-providers/tree-provider-factory";
import { fpJoin, fpNormalizeForCompare } from "../../core/utils/file-path";
import { LatestRequest } from "../../core/utils/latest-request";
import { toMnemeHref } from "../../../shared/mneme-link";
import { editorRegistry } from "../base/editorRegistry";
import { untranslated } from "../../../shared/i18n/t";

/** Search mode passed to `search`. Hybrid (FTS + vector) is the default; it
 *  degrades to text until the embedding model is provisioned. */
export type MnemeSearchMode = "text" | "vector" | "hybrid";

/** How often the page rechecks `list_roots` while its root is not ready. */
const ROOT_RECHECK_MS = 3000;

export interface MnemeRootEditorState extends EditorStateBase {
    /** State-type discriminator. */
    /** Absolute folder of the Mneme root (the parent of the clicked `.mneme`). */
    rootFolder: string;
    /** Resolved Mneme root name (e.g. "TestWiki"). Empty until resolved. */
    rootName: string;
    /** True while resolving the root name from the sidecar. */
    resolving: boolean;
    /** Set when the root can't be resolved (not registered / not connected). */
    error?: string;
    /** State of the resolved root, and why it is not ready. */
    rootState: WikiRootState;
    rootReason?: string;

    // --- Sidebar tree (persisted across restart / cross-window) ---
    /** Tree expansion snapshot for the `mneme-tree` panel — re-applied after the
     *  root re-resolves on restore. @see TreeProviderViewSavedState */
    treeState?: TreeProviderViewSavedState;
    /** Selected file href in the tree — highlighted on restore. */
    selectedHref?: string;

    // --- Search — all transient (skipSave); reset on restore. ---
    /** Current query text. */
    searchQuery: string;
    /** Selected search mode (default "hybrid"). */
    searchMode: MnemeSearchMode;
    /** True while a `search` call is in flight. */
    searching: boolean;
    /** Last result set (already ranked; render in order). */
    results: WikiSearchHit[];
    /** Degraded-mode note from the tool (e.g. "semantic search unavailable"). */
    searchNote?: string;
    /** Set when a search call fails / the connection is down. */
    searchError?: string;
    /** False until the first search runs — distinguishes the initial hint from "no results". */
    hasSearched: boolean;

    // --- Filters — all transient; folded into search on the next run. ---
    /** Include tags — a result must carry all of these. */
    filterTags: string[];
    /** Exclude tags — a result must carry none of these. */
    filterExcludeTags: string[];
    /** Inclusive `created` lower bound, ISO `YYYY-MM-DD` or "" (unset). */
    dateFrom: string;
    /** Inclusive `created` upper bound, ISO `YYYY-MM-DD` or "" (unset). */
    dateTo: string;
    /** Tag vocabulary for this root (from `tags`) — feeds the tag pickers' autocomplete. */
    tagVocab: string[];
    /** Guards the one-shot lazy `tags` load (on first filter expand). */
    tagVocabLoaded: boolean;
}

/** Folder name (basename) of a root folder path, or "Mneme" when empty. */
function rootFolderName(rootFolder: string): string {
    return rootFolder.replace(/[/\\]+$/, "").split(/[/\\]/).pop() || "Mneme";
}

export const getDefaultMnemeRootEditorState = (): MnemeRootEditorState => ({
    // Per-instance UUID — keys this editor in `page.editors[]`. Two roots open at
    // once are two distinct instances, each contributing its own `mneme-tree` panel.
    id: crypto.randomUUID(),
    title: untranslated("Mneme"),
    modified: false,
    editor: EditorId.mnemeRoot,
    rootFolder: "",
    rootName: "",
    resolving: false,
    rootState: "ready",
    searchQuery: "",
    searchMode: "hybrid",
    searching: false,
    results: [],
    hasSearched: false,
    filterTags: [],
    filterExcludeTags: [],
    dateFrom: "",
    dateTo: "",
    tagVocab: [],
    tagVocabLoaded: false,
});

/**
 * Mneme root editor.
 *
 * Opened by clicking a `.mneme` folder in any file tree (mirrors `.git` → Git
 * Tree). The main view is a "Mneme" placeholder for now; the editor's value is
 * its **read-only file-tree secondary panel** (`mneme-tree`), driven by a
 * {@link MnemeTreeProvider} for the resolved root. Follows the Git Tree
 * "survive navigation, close only via the panel `x`" lifecycle, and is a
 * per-root navigation singleton so re-clicking the same `.mneme` reuses this
 * instance instead of stacking duplicate panels.
 */
export class MnemeRootEditorModel extends EditorModel<MnemeRootEditorState> {
    readonly editorId = EditorId.mnemeRoot;

    noLanguage = true;
    skipSave = true;
    showBackgroundOrnament = true;

    /** Tree provider for the resolved root — null until `resolveRoot` succeeds. */
    treeProvider: MnemeTreeProvider | null = null;

    /** Tree expansion snapshot (sidebar panel) — persisted via `state.treeState`,
     *  set by the panel view's `onStateChange`. Plain field (not reactive) to
     *  avoid re-render churn on every expand toggle. */
    treeState: TreeProviderViewSavedState | undefined = undefined;

    /** Connection-status subscription, so a late connection self-resolves. */
    private _statusSub: (() => void) | null = null;

    /** Runs only while the root is not ready. */
    private _recheckTimer: ReturnType<typeof setInterval> | null = null;

    private readonly searchRequest = new LatestRequest();

    getIconElement = (): SVGElement | undefined => MemoryIcon.createElement({ color: MEMORY_ICON_COLOR });

    /** The `.mneme` directory represented by this editor, only while the
     *  current marker still resolves to Mneme Root. */
    get folderAnchor(): string | undefined {
        const rootFolder = this.state.get().rootFolder;
        if (!rootFolder) return undefined;
        const anchorFolder = fpJoin(rootFolder, ".mneme");
        return editorRegistry.resolveForFolder(anchorFolder) === this.editorId
            ? anchorFolder
            : undefined;
    }

    findCompatibleEditors(): string[] {
        const anchorFolder = this.folderAnchor;
        return anchorFolder ? editorRegistry.getFolderEditors(anchorFolder) : [];
    }

    /** Register the read-only "Wiki" tree panel when attached to a page
     *  (Pattern B — the editor is its own surviving secondary view). */
    setPage(page: IPageHost | null): void {
        super.setPage(page);
        if (page && !this.secondaryView?.length) {
            this.secondaryView = ["mneme-tree"];
        }
    }

    /** Survive navigation (Pattern B): the base default would clear the panel,
     *  so override to a no-op. The sole removal path is the panel's "x". */
    beforeNavigateAway(): void {
        // Intentionally empty — survive unconditionally.
    }

    /** Per-page singleton: re-navigating to the SAME root's `.mneme` reuses this
     *  instance (promote back to main) rather than building a duplicate panel. A
     *  DIFFERENT root does not match → a second instance + a second panel. */
    matchesNavigationTarget(target: string | undefined, filePath: string): boolean {
        if (target !== EditorId.mnemeRoot) return false;
        const link = decodeMnemeFolderLink(filePath);
        return !!link && fpNormalizeForCompare(link.rootFolder) === fpNormalizeForCompare(this.state.get().rootFolder);
    }

    /** Manual close (the panel "x"): detach + dispose this editor only. */
    async requestClose(): Promise<void> {
        await this.page?.releaseEditor(this, { dispose: true });
    }

    /** Seed rootFolder + provisional title from a decoded `mneme-folder://` link,
     *  then resolve the root name from the sidecar. */
    initFromRootFolder(rootFolder: string): void {
        this.state.update((s) => {
            s.rootFolder = rootFolder;
            s.title = rootFolderName(rootFolder);
            s.resolving = true;
        });
        this.ensureStatusSub();
        void this.resolveRoot();
    }

    /** Session-restore entry — rootFolder rides the persisted state. */
    restoreFromState(): void {
        this.ensureStatusSub();
        void this.resolveRoot();
    }

    /** Persistence restore (app restart + cross-window drag). The no-host restore
     *  path assigns the persisted state then calls `restore()`. Re-resolve from the
     *  sidecar: clear any stale persisted `rootName` so `resolveRoot()` runs (it
     *  short-circuits when `rootName` is already set) and rebuilds the tree
     *  provider. `ensureStatusSub` makes it self-heal if Mneme connects late. */
    async restore(): Promise<void> {
        if (!this.state.get().rootFolder) return;
        this.stopRecheck();
        this.state.update((s) => { s.rootName = ""; s.rootState = "ready"; s.rootReason = undefined; });
        this.restoreFromState();
    }

    /** Panel view → model: store the tree expansion snapshot for persistence. */
    setTreeState(state: TreeProviderViewSavedState): void {
        this.treeState = state;
    }

    /** Panel view → model: the selected file href (persisted + drives highlight). */
    setSelectedHref(href: string | undefined): void {
        this.state.update((s) => { s.selectedHref = href; });
    }

    /** Inject the tree expansion snapshot (a plain field) into the persisted
     *  state alongside the reactive state (which already carries `selectedHref`). */
    getRestoreData(): EditorDescriptor {
        const s = this.state.get();
        return {
            editorId: this.editorId,
            id: s.id,
            state: { ...s, treeState: this.treeState } as unknown as Record<string, unknown>,
        };
    }

    applyRestoreData(data: RestoreData<MnemeRootEditorState>): void {
        super.applyRestoreData(data);
        if (data.treeState) this.treeState = data.treeState;
    }

    /** Subscribe once to connection status so a root opened while Mneme is down
     *  resolves automatically when the shared connection comes up. */
    private ensureStatusSub(): void {
        if (this._statusSub) return;
        this._statusSub = mnemeConnection.onStatusChange((status) => {
            if (status !== "connected") return;
            if (this.state.get().rootName) void this.refreshRootState();
            else void this.resolveRoot();
        });
    }

    private setRootState(rootState: WikiRootState, reason: string | undefined): void {
        this.state.update((s) => { s.rootState = rootState; s.rootReason = reason; });
        if (rootState === "ready") this.stopRecheck();
        // `_statusSub` is null after `dispose`: a late answer must not start a timer that nothing stops.
        else if (this._statusSub) this._recheckTimer ??= setInterval(() => { void this.refreshRootState(); }, ROOT_RECHECK_MS);
    }

    private stopRecheck(): void {
        if (!this._recheckTimer) return;
        clearInterval(this._recheckTimer);
        this._recheckTimer = null;
    }

    /** The folder is not (or no longer) a registered root: drop all that belongs to one. */
    private showNotRegistered(): void {
        this.stopRecheck();
        this.searchRequest.cancel();
        const provider = this.treeProvider;
        this.treeProvider = null;
        this.state.update((s) => {
            s.resolving = false;
            s.error = "Not a registered Mneme root.";
            s.rootName = "";
            s.rootState = "ready";
            s.rootReason = undefined;
            s.results = [];
            s.searching = false;
            s.hasSearched = false;
            s.searchNote = undefined;
            s.searchError = undefined;
            s.tagVocab = [];
            s.tagVocabLoaded = false;
        });
        provider?.dispose();
    }

    /** Re-read the state of the resolved root; a failed call changes nothing. */
    private async refreshRootState(): Promise<void> {
        const rootName = this.state.get().rootName;
        const client = mnemeConnection.getClient();
        if (!rootName || !client) return;
        try {
            const roots = (await mnemeClient.listRoots(client))?.roots;
            // The editor can be disposed or restored while the call is in flight.
            if (!roots || !this._statusSub || this.state.get().rootName !== rootName) return;
            const match = roots.find((r) => r.name === rootName);
            if (match) this.setRootState(mnemeRootState(match), match.error);
            else this.showNotRegistered();
        } catch {
            // Keep the last known state; the timer or the next connection asks again.
        }
    }

    /** Resolve the root name by matching `rootFolder` against the sidecar's
     *  registered roots (`list_roots`), then build the tree provider. */
    private async resolveRoot(): Promise<void> {
        const rootFolder = this.state.get().rootFolder;
        if (!rootFolder || this.state.get().rootName) return;

        const client = mnemeConnection.getClient();
        if (!client) {
            this.state.update((s) => { s.resolving = false; s.error = "Mneme is not connected."; });
            return;
        }

        this.state.update((s) => { s.resolving = true; s.error = undefined; });
        try {
            const roots = (await mnemeClient.listRoots(client))?.roots ?? [];
            const target = fpNormalizeForCompare(rootFolder);
            const match = roots.find((r) => fpNormalizeForCompare(r.folder) === target);
            if (!match) {
                this.showNotRegistered();
                return;
            }
            this.treeProvider = createTreeProvider({ type: "mneme", rootPath: match.name });
            // Before the name, so the tree does not list a root that cannot answer.
            this.setRootState(mnemeRootState(match), match.error);
            this.state.update((s) => {
                s.resolving = false;
                s.error = undefined;
                s.rootName = match.name;
                s.title = match.name;
            });
        } catch {
            this.state.update((s) => { s.resolving = false; s.error = "Failed to reach Mneme."; });
        }
    }

    /** Update the query text (no auto-search — submit is explicit). */
    setQuery(query: string): void {
        this.state.update((s) => { s.searchQuery = query; });
    }

    /** Update the search mode; takes effect on the next `runSearch()`. */
    setMode(mode: MnemeSearchMode): void {
        if (mode !== "text" && mode !== "vector" && mode !== "hybrid") {
            throw new Error(`Invalid Mneme search mode ${JSON.stringify(mode)}; expected text, vector, or hybrid.`);
        }
        this.state.update((s) => { s.searchMode = mode; });
    }

    /** Set the include-tags filter (applied on the next `runSearch()`). */
    setFilterTags(tags: string[]): void {
        this.state.update((s) => { s.filterTags = tags; });
    }

    /** Set the exclude-tags filter (applied on the next `runSearch()`). */
    setExcludeTags(tags: string[]): void {
        this.state.update((s) => { s.filterExcludeTags = tags; });
    }

    /** Set the inclusive `created` lower bound (ISO `YYYY-MM-DD`, or "" to clear). */
    setDateFrom(date: string): void {
        this.state.update((s) => { s.dateFrom = date; });
    }

    /** Set the inclusive `created` upper bound (ISO `YYYY-MM-DD`, or "" to clear). */
    setDateTo(date: string): void {
        this.state.update((s) => { s.dateTo = date; });
    }

    /** Clear all filters (tags + dates). Does not auto-search. */
    clearFilters = (): void => {
        this.state.update((s) => {
            s.filterTags = [];
            s.filterExcludeTags = [];
            s.dateFrom = "";
            s.dateTo = "";
        });
    };

    /** Lazily load this root's tag vocabulary (`tags`) for the filter pickers'
     *  autocomplete. One-shot; best-effort (a failed load leaves it retryable). */
    async loadTagVocab(): Promise<void> {
        const { rootName, tagVocabLoaded } = this.state.get();
        if (tagVocabLoaded || !rootName) return;
        const client = mnemeConnection.getClient();
        if (!client) return;
        try {
            const data = await mnemeClient.tags(client, rootName);
            const vocab = (data?.tags ?? []).map((t) => t.tag);
            this.state.update((s) => { s.tagVocab = vocab; s.tagVocabLoaded = true; });
        } catch {
            // Best-effort: leave tagVocabLoaded false so a later expand can retry.
        }
    }

    /** Run a `search` scoped to this root and store the ranked results. */
    async runSearch(): Promise<void> {
        const { searchQuery, searchMode, rootName, filterTags, filterExcludeTags, dateFrom, dateTo } =
            this.state.get();
        const query = searchQuery.trim();
        if (!query || !rootName) return;

        // Build the payload, omitting empty filters so the tool gets a clean request.
        const args: Record<string, unknown> = { query, mode: searchMode, subtree: rootName, topK: 20 };
        if (filterTags.length) args.tags = filterTags;
        if (filterExcludeTags.length) args.excludeTags = filterExcludeTags;
        if (dateFrom || dateTo) args.dateRange = { from: dateFrom || null, to: dateTo || null };

        this.state.update((s) => { s.searching = true; s.searchError = undefined; });
        const show = (results: WikiSearchHit[], searchNote: string | undefined, searchError?: string) => {
            this.state.update((s) => {
                s.results = results;
                s.searchNote = searchNote;
                s.searchError = searchError;
                s.hasSearched = true;
                s.searching = false;
            });
        };
        await this.searchRequest.run(async () => {
            await this.refreshRootState();
            // The root can have been removed meanwhile.
            if (this.state.get().rootName !== rootName || this.state.get().rootState !== "ready") return null;
            const client = mnemeConnection.getClient();
            if (!client) return { error: "Mneme is not connected." };
            return { data: await mnemeClient.search(client, args) };
        }, (answer) => {
            if (!answer) {
                this.state.update((s) => { s.searching = false; });
            } else if ("error" in answer) {
                show([], undefined, answer.error);
            } else {
                // A search hit names the address (`tree` and `timeline` name resource URIs); the page holds links.
                const results = (answer.data?.results ?? []).map((hit) =>
                    ({ ...hit, uri: toMnemeHref(hit.uri) }));
                show(results, answer.data?.note);
            }
        }, () => show([], undefined, "Search failed."));
    }

    async dispose(): Promise<void> {
        this._statusSub?.();
        this._statusSub = null;
        this.stopRecheck();
        this.searchRequest.cancel();
        this.treeProvider?.dispose();
        this.treeProvider = null;
        // Do NOT dispose mnemeConnection — it is shared across the app.
        await super.dispose();
    }
}
