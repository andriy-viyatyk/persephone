import { InternalEditorIds } from "../../editors/base/editor-ids";
import { TOneState } from "../../core/state/state";
import { afterDispatch } from "../../core/state/dispatch";
import type { SwitchCaller } from "../../editors/base/editor-switch";
import type { EditorModelInstance as EditorModel } from "../../editors/base";
import {
    explorerRootForPanels, pageDisplayTitle, autoInitExplorer,
    toggleNavigator as togglePageNavigator,
} from "../../editors/explorer/page-explorer";
import type { PageDescriptor } from "../../../shared/persistence";
import { mergeSourceSession, type SourceSession } from "../../../shared/source-session";
import {
    DEFAULT_WIDTH,
    MAX_WIDTH,
    MIN_WIDTH,
    SECONDARY_VIEWS_WIDTH_KEY,
    SecondaryViewsModel,
    resolveActivePanel,
    ISecondaryViewsState,
} from "./SecondaryViewsModel";
import type { IPageHost } from "./IPageHost";
import type { IDocumentPages } from "./document-pages";
import type { IContentPipe } from "../types/io.pipe";
import { isFileBackedPipe } from "../../content/archive-entry-form";
import type { EditorReleaseReason } from "../../editors/base/EditorModel";
import { editorCache } from "../editor-cache";
import { PageHistory } from "./PageHistory";
import { secondaryViewsToggled, panelExpanded, Subscription } from "../../core/state/events";
import { panelKey, parsePanelKey, panelIdOf, isCompositePanelKey } from "./panel-key";
import { DisposableStore } from "../../../shared/disposable-store";
import { uiPreferences } from "../ui-preferences";
import { t } from "../../../shared/i18n/t";
import { ui } from "../ui";
import { PageRestore } from "./PageRestore";
import { PageLeave } from "./PageLeave";
import { pullEditorsEdits } from "../../editors/content-host/remote-edits";
import { RecoveryPlaceholder } from "./RecoveryPlaceholder";
import { canCloseNormal, canSetPinSide } from "./page-tab-state";

interface PageModelOptions {
    seedSecondaryViewsWidth?: boolean;
}

/** Reactive page-level state — UI subscribes to this for repaint on page changes. */
export type PagePinSide = "left" | "right" | undefined;

/** The right-pin popover size the user chose, in CSS pixels. It does not follow window resizes;
 *  the limits below only clamp what is drawn, so the chosen size comes back when there is room. */
export interface PagePopoverSize {
    width: number;
    height: number;
    /** Set when the user dragged the popover (nearly) to full height: it then fills the page area's
     *  height and follows window resizes, until a drag makes it shorter again. */
    fullHeight?: boolean;
}

/** A drag that ends at or above this share of the maximum height switches to full-height mode. */
export const POPOVER_FULL_HEIGHT_SNAP = 0.98;

/** Largest right-pin popover size, as a fraction of the page area. At full height the popover
 *  reads as a right-side panel; the view keeps its edge inset inside that limit. */
export const POPOVER_MAX_WIDTH = 0.8;
export const POPOVER_MAX_HEIGHT = 1;

export interface IPageState {
    /** Which page-strip zone this page belongs to. */
    pinSide: PagePinSide;
    /** Popover width and height as fractions of the current pages container. */
    popoverSize: PagePopoverSize | undefined;
    /** Current main editor ID — changes on navigation, notifies subscribers for editor swap. */
    mainEditorId: string | null;
    /** Bumped whenever `editors[]` changes (attach/detach) or an editor's panel-list
     *  flips. Drives the SecondaryViews repaint and the per-page persistence
     *  subscription's editor-membership reconciliation. */
    version: number;
    /** Whether the sidebar (SecondaryViewsModel) exists. Kept for backward compat
     *  with existing UI; equivalent to `hasSidebar` getter. */
    hasSidebar: boolean;
    /** Length of the Markdown back-navigation stack. Drives the Markdown view's
     *  Back button visibility (shown iff > 0). */
    canGoBack?: boolean;
    canGoForward?: boolean;
}

const defaultPageState: IPageState = {
    pinSide: undefined,
    popoverSize: undefined,
    mainEditorId: null,
    version: 0,
    hasSidebar: false,
    canGoBack: false,
    canGoForward: false,
};

export class PageModel implements IPageHost {
    /** Stable page UUID — tab identity and cache key. Never changes. */
    readonly id: string;
    recovery?: RecoveryPlaceholder;

    get isInert(): boolean { return this.recovery !== undefined; }
    get isDisposed(): boolean { return this.pageDisposed; }

    /** Reactive page-level state. UI subscribes directly for repainting. */
    readonly state = new TOneState<IPageState>({ ...defaultPageState });

    readonly restore = new PageRestore();
    readonly leave = new PageLeave();

    /**
     * All editors attached to this page. Order matches sidebar panel order.
     * One of these may also be the main editor (flagged by `_mainEditorId`).
     * Holds EditorModel instances.
     */
    readonly editors: EditorModel[] = [];

    /**
     * Which editor in `editors[]` is the main (content area). Null = no main;
     * page is sidebar-only (explorer-only, archive-root, link-collection).
     */
    private _mainEditorId: string | null = null;

    /** Close callback — set by PagesModel.attachPage(). */
    onClose?: () => void;
    /** Set by PagesModel.attachPage(). */
    documentPages?: IDocumentPages;

    // ── Sidebar state ─────────────────────────────────────────────────

    /** Sidebar model — pure reactive state (open/close/width/activePanel). */
    secondaryViewsModel: SecondaryViewsModel | null = null;
    /** Pre-model seed for `activePanel`, used before the sidebar model is lazily
     *  created (and to carry the value into it on creation). */
    private _activePanel = "explorer";
    private readonly seedSecondaryViewsWidth: boolean;
    private hadPanels = false;
    private emptyPanelCloseScheduled = false;

    /** Which panel is currently active/expanded.
     *  Values: "explorer", "search", or a secondary panel ID.
     *  Backed by the sidebar model once it exists, else the seed. */
    get activePanel(): string {
        return this.secondaryViewsModel?.state.get().activePanel ?? this._activePanel;
    }

    /** Quiet setter — no events. Used by detach-adjust and restore. The
     *  side-effecting path is setSecondaryViewsState(). Does NOT create the
     *  sidebar model (avoids resurrecting a sidebar during a last-panel detach). */
    set activePanel(value: string) {
        this._activePanel = value;
        this.secondaryViewsModel?.setStateQuiet({ activePanel: value });
    }

    /** The bare panel-type id of the active panel (composite `activePanel` is
     *  `${editorId}::${panelId}`). Use this for "is panel X expanded" checks. */
    get activePanelId(): string {
        return panelIdOf(this.activePanel);
    }

    // ── Per-editor slice subscriptions ────────────────────────────────

    private _editorSubs = new Map<string, () => void>();
    private readonly subscriptions = new DisposableStore();
    private pageDisposed = false;
    private disposedNotified = false;

    /**
     * Fires exactly once, at the start of `dispose()` — this page's *true* teardown.
     *
     * Use this, not `onClose`, to release anything keyed on a page. `onClose` is a single
     * field that `PagesModel.attachPage()` **assigns** and `detachPage()` **clears**, and the
     * cross-window transfer path deliberately relies on that (see the comment on
     * `PagesModel.removePage`) — so a wrapper composed onto `onClose` is silently dropped when
     * a page moves between windows. `onClose` also fires only from the interactive `close()`,
     * while `dispose()` is reached by every teardown path.
     *
     * Added for the capability bus, which must settle a caller's
     * in-flight intents when its page goes away.
     */
    readonly disposed = new Subscription<void>();
    readonly mainEditorChanged = new Subscription<void>();
    private readonly pendingCleanupPromises = new Set<Promise<void>>();

    // ── Session only ─────────────────────────────────────────────────
    // Rules live in page-source-session.ts; the page only carries the fact.

    private _sourceSession?: SourceSession;

    /** What the page inherited: the privacy and the route of the page it was opened out of. */
    get sourceSession(): SourceSession | undefined { return this._sourceSession; }

    /** Only ever tightens ("user" wins over "agent", a second route gives "unknown"); there is no way back. */
    markSource(source: SourceSession | undefined): void {
        if (!source) return;
        this._sourceSession = mergeSourceSession(this._sourceSession, source);
        if (this._sourceSession?.privacy) {
            for (const editor of this.editors) this.keepEditorOffDisk(editor);
        }
        this.state.update((s) => { s.version++; });
    }

    private keepEditorOffDisk(editor: EditorModel): void {
        for (const id of new Set([editor.id, editor.contentHost?.state.get().id ?? editor.id])) {
            editorCache.keepInMemory(id);
            void editorCache.deleteDiskFiles(id);
        }
    }

    // ?? Board layout state ???????????????????????????????????????????????????

    /** Board layout ownership, kept in memory with the page. */
    private _lockedBoardRoot: string | undefined;

    setLockedBoardRoot(root: string): void {
        this._lockedBoardRoot = root;
        this.pinSide = undefined;
        this.state.update((state) => { state.version++; });
    }

    get lockedBoardRoot(): string | undefined {
        return this._lockedBoardRoot;
    }

    get isLockedBoardPage(): boolean {
        return this.lockedBoardRoot !== undefined;
    }

    // ── Page navigation history ─────────────────────────────────────────

    readonly history: PageHistory;
    constructor(id?: string, options: PageModelOptions = {}) {
        this.id = id ?? crypto.randomUUID();
        this.history = new PageHistory(this, () => {
            const snapshot = this.history.snapshot();
            this.state.update((state) => {
                state.canGoBack = snapshot.back.length > 0;
                state.canGoForward = snapshot.forward.length > 0;
            });
        });
        this.seedSecondaryViewsWidth = options.seedSecondaryViewsWidth ?? true;
    }

    // ── Derived getters ───────────────────────────────────────────────

    set mainEditor(editor: EditorModel | null) {
        if (this.isInert) return;
        if (editor && !this.editors.includes(editor)) {
            this.attach(editor);
        }
        this._mainEditorId = editor?.id ?? null;
        this.state.update((s) => { s.mainEditorId = editor?.id ?? null; });
    }

    /** Main editor instance. Host-owned content remains available through `contentHost`. */
    get mainEditor(): EditorModel | null {
        if (!this._mainEditorId) return null;
        return this.editors.find((e) => e.id === this._mainEditorId) ?? null;
    }

    /** Find an editor already attached to this page whose backing file is `filePath`.
     *  Lets navigation promote an existing editor (e.g. a modified Link editor
     *  surviving as a sidebar panel) back to main instead of building a
     *  duplicate. */
    findEditorByFilePath(filePath: string): EditorModel | null {
        if (!filePath) return null;
        return (
            this.editors.find(
                (e) => e.filePath === filePath,
            ) ?? null
        );
    }

    /** Panel contributors in their declared order; equal orders retain attach order. */
    get panelEditors(): EditorModel[] {
        const editors = this.editors.filter((e) => e.contributesPanels());
        return editors.sort((a, b) => a.panelOrder - b.panelOrder);
    }

    // ── Pinned (reactive) ────────────────────────────────────────────

    get pinSide(): PagePinSide {
        return this.state.get().pinSide;
    }

    set pinSide(value: PagePinSide) {
        if (canSetPinSide(this, value)) this.state.update((s) => { s.pinSide = value; });
    }

    get popoverSize(): PagePopoverSize | undefined {
        return this.state.get().popoverSize;
    }

    set popoverSize(value: PagePopoverSize | undefined) {
        this.state.update((s) => { s.popoverSize = value; });
    }

    get pinned(): boolean {
        return this.pinSide === "left";
    }

    set pinned(value: boolean) {
        if (value) this.pinSide = "left";
        else if (this.pinSide === "left") this.pinSide = undefined;
    }

    // ── Derived properties ───────────────────────────────────────────

    /** Display title — delegates to mainEditor, or "Empty" for empty pages. */
    get title(): string {
        return pageDisplayTitle(this);
    }

    /** Aggregate modified flag: true if any editor in `editors[]` is modified. */
    get modified(): boolean {
        if (this.recovery) return this.recovery.descriptor.modified || this.recovery.descriptor.editors.some((editor) => editor.state.modified === true || editor.host?.state.modified === true);
        return this.editors.some((e) => e.modified);
    }

    /** Whether this page has an active sidebar. */
    get hasSidebar(): boolean {
        return this.editors.some((e) => e.contributesPanels()) || this.secondaryViewsModel !== null;
    }

    /** The sidebar is mandatory (forced open, non-closeable) when a non-optional
     *  panel contributor (Link/Archive/Todo/Git/…) is the page's content: the page
     *  has no main editor, or the main editor is that contributor. A contributor
     *  left as a sidebar panel beside an unrelated main editor (a Git Tree that
     *  survived navigation to a file) does not force it: closing the sidebar there
     *  hides nothing the page needs. Explorer, Boards and Clipboard are optional. */
    get sidebarMandatory(): boolean {
        const forcesSidebar = (e: EditorModel): boolean => e.contributesPanels() && !e.sidebarOptional;
        if (!this.editors.some(forcesSidebar)) return false;
        const main = this.mainEditor;
        return !main || forcesSidebar(main);
    }

    // ── Membership primitives ─────────────────────────────────────────

    /** Add an editor to `editors[]`. No-op if already present.
     *
     *  Subscribe to the editor's `secondaryView` slice
     *  via the TOneState selector overload. The handler fires only when the
     *  panel list reference changes; visibility criterion enforced in
     *  `onEditorPanelsChanged`. */
    attach(editor: EditorModel): void {
        if (this.editors.includes(editor)) return;
        this.editors.push(editor);
        // Second layer: creating functions keep the id in memory before the editor's first write.
        if (this._sourceSession?.privacy) this.keepEditorOffDisk(editor);
        editor.setPage(this);
        const prior = this._editorSubs.get(editor.id);
        prior?.();
        const unsub = this.subscriptions.add(editor.state.subscribe(
            () => this.onEditorPanelsChanged(editor),
            (s) => (s as { secondaryView?: string[] }).secondaryView,
        ));
        this._editorSubs.set(editor.id, unsub);
        this.state.update((s) => {
            s.version++;
            s.hasSidebar = this.hasSidebar;
        });
        this._enforceMandatoryOpen();
    }

    /** Remove an editor from `editors[]`. Does NOT dispose — caller decides.
     *  Used by visibility-criterion auto-detach and explicit user actions. */
    detach(editor: EditorModel): void {
        const idx = this.editors.indexOf(editor);
        if (idx < 0) return;
        this.editors.splice(idx, 1);
        const idStillInUse = this.editors.some((e) => e.id === editor.id);
        if (!idStillInUse) {
            this._editorSubs.get(editor.id)?.();
            this._editorSubs.delete(editor.id);
        }
        editor.setPage(null);
        if (this._mainEditorId === editor.id && !idStillInUse) {
            this._mainEditorId = null;
            this.state.update((s) => { s.mainEditorId = null; });
        }
        // Adjust activePanel if it pointed to a panel this editor owned. A
        // composite key carries the owning editor id; a bare value (a pre-
        // persisted id not yet converted by an accordion click) is matched
        // against the detached editor's own panel ids.
        const active = parsePanelKey(this.activePanel);
        const ownedByDetached = active.editorId
            ? active.editorId === editor.id
            : (editor.secondaryView?.includes(active.panelId) ?? false);
        if (ownedByDetached) {
            this.activePanel = this.composedPanels()[0]?.key ?? "";
        }
        this.state.update((s) => {
            s.version++;
            s.hasSidebar = this.hasSidebar;
        });
        this._enforceMandatoryOpen();
    }

    /** Detach an editor before optionally disposing it after an explicit close. */
    async releaseEditor(editor: EditorModel, { dispose }: { dispose: boolean }): Promise<void> {
        const target = this.editors.find((candidate) => candidate.id === editor.id) ?? editor;
        this.detach(target);
        if (dispose) await target.dispose();
    }

    /** Defer editor cleanup until detach-driven page/editor subscribers have settled. */
    private deferEditorCleanup(cleanup: () => Promise<void>): void {
        if (this.pageDisposed) {
            this.startEditorCleanup(cleanup);
            return;
        }

        // A queued cleanup is held in dispatch.ts, not this PageModel. No current page-close path runs
        // inside a state dispatch; if that invariant changes, the cleanup can escape this page's drain.
        afterDispatch(() => {
            this.startEditorCleanup(cleanup);
        });
    }

    private startEditorCleanup(cleanup: () => Promise<void>): void {
        const promise = Promise.resolve().then(cleanup);
        this.pendingCleanupPromises.add(promise);
        const forget = (): void => { this.pendingCleanupPromises.delete(promise); };
        void promise.then(forget, forget);
    }

    private async drainDeferredEditorCleanup(): Promise<void> {
        // This drain cannot flush callbacks still queued in dispatch.ts; it awaits only admitted cleanup promises.
        while (this.pendingCleanupPromises.size) {
            await Promise.all([...this.pendingCleanupPromises]);
        }
    }

    /**
     * Slice-subscription handler from `attach()`. Fires when the editor's
     * `secondaryView` slice changes (panel list flips). Bumps version and
     * enforces the visibility criterion.
     */
    onEditorPanelsChanged(editor: EditorModel): void {
        this.state.update((s) => {
            s.version++;
            s.hasSidebar = this.hasSidebar;
        });
        this._enforceMandatoryOpen();
        if (!this.editors.includes(editor)) return;
        if (editor.id !== this._mainEditorId && !editor.contributesPanels()) {
            this.detach(editor);
            // Wait for detach-driven page/editor subscribers to settle before disposing the editor.
            this.deferEditorCleanup(async () => {
                await editor.dispose();
            });
        }
    }

    // ── Main editor swap ───────────────────────────────────────────────

    /**
     * Replace (or clear) the main editor. Handles lifecycle:
     *  - calls beforeNavigateAway on the old main
     *  - attaches new editor if not already present
     *  - sets _mainEditorId
     *  - fires notifyMainEditorChanged and mainEditorChanged for a non-null main
     *  - applies visibility criterion to the old main (detach + dispose if no panels)
     */
    async setMainEditor(newEditor: EditorModel | null): Promise<void> {
        if (this.isInert) return;
        const oldMain = this.mainEditor;
        if (oldMain && newEditor && oldMain !== newEditor) {
            oldMain.beforeNavigateAway(newEditor);
        }
        if (newEditor && !this.editors.includes(newEditor)) {
            this.attach(newEditor);
        }
        this._mainEditorId = newEditor?.id ?? null;
        this.state.update((s) => { s.mainEditorId = this._mainEditorId; });

        let editorToDispose: EditorModel | null = null;
        const idTransferred = !!(oldMain && newEditor && oldMain.id === newEditor.id);
        // Survival criteria: panel contributors demote to the sidebar; a
        // keep-alive editor (busy Board) stays attached as an invisible
        // ownership handle. Everything else is detached + disposed.
        if (
            oldMain &&
            oldMain !== newEditor &&
            !oldMain.contributesPanels() &&
            !oldMain.keepAliveOnNavigation()
        ) {
            this.detach(oldMain);
            editorToDispose = oldMain;
        }

        this.notifyMainEditorChanged();
        if (newEditor) this.mainEditorChanged.send(undefined);

        if (editorToDispose) {
            const editor = editorToDispose;
            // Wait for detach-driven page/editor subscribers to settle before disposing the old
            // editor; cache deletion remains part of that same cleanup boundary.
            this.deferEditorCleanup(async () => {
                await editor.dispose();
                if (!idTransferred) {
                    await editorCache.deleteFiles(editor.id);
                }
            });
        }
    }

    /** Switch-widget transition ("open this file in editor X"). Implementation
     *  lives in editors/base/editor-switch.ts; the dynamic import is the editor
     *  code-splitting boundary that keeps switching machinery out of the page model. */
    async switchMainEditor(newEditorId: string, by?: SwitchCaller): Promise<void> {
        if (this.isInert) return;
        const { switchMainEditor } = await import("../../editors/base/editor-switch");
        return switchMainEditor(this, newEditorId, by);
    }

    /**
     * Notify every editor (except the new main) that the main editor changed.
     * Editors may react — e.g., ArchiveEditor self-evicts when the new main
     * wasn't opened from its archive.
     */
    notifyMainEditorChanged(): void {
        const main = this.mainEditor;
        for (const editor of [...this.editors]) {
            if (editor === main) continue;
            editor.onMainEditorChanged(main);
        }
        // Some editors may have cleared their secondaryView during the
        // notification — their slice subscriptions will fire detach via
        // onEditorPanelsChanged.
    }

    async promoteToMain(editor: EditorModel): Promise<void> {
        const target = this.editors.find((candidate) => candidate.id === editor.id);
        if (this._mainEditorId === editor.id) {
            await this.setMainEditor(null);
        } else if (target) {
            await this.setMainEditor(target);
        }
    }

    // ── Sidebar / SecondaryViews ────────────────────────────────────────

    /**
     * Owner-provided controlled setState for the SecondaryViews component.
     * The single side-effecting entry point: merges the patch into the sidebar
     * model and fires the matching effects — onPanelExpanded + panelExpanded on
     * activePanel change, secondaryViewsToggled on open change. Width is clamped.
     */
    setSecondaryViewsState = (patch: Partial<ISecondaryViewsState>): void => {
        // Mandatory-open clamp: ignore close requests while a mandatory panel is
        // present (width / activePanel still apply).
        if (patch.open === false && this.sidebarMandatory) {
            patch = { ...patch, open: true };
        }
        const nav = this.ensureSecondaryViewsModel();
        const prev = nav.state.get();
        nav.state.update((s) => {
            if (patch.open !== undefined) s.open = patch.open;
            if (patch.width !== undefined) s.width = Math.max(120, patch.width);
            if (patch.activePanel !== undefined) s.activePanel = patch.activePanel;
        });
        if (patch.activePanel !== undefined && patch.activePanel !== prev.activePanel) {
            this._activePanel = patch.activePanel;
            // Side effects use the BARE panel id (the composite key carries the
            // owning editor id). Resolve the owner by id first, then fall back to
            // a panel-type match for a bare/seed value.
            const { editorId, panelId } = parsePanelKey(patch.activePanel);
            const owner = this.editors.find((e) => e.id === editorId)
                ?? this.editors.find((e) => e.secondaryView?.includes(panelId));
            owner?.onPanelExpanded(panelId);
            panelExpanded.send({ pageId: this.id, panelId });
        }
        if (patch.open !== undefined && patch.open !== prev.open) {
            secondaryViewsToggled.send({ pageId: this.id, isOpen: patch.open });
        }
    };

    /** Remember the final width of a completed secondary-views resize gesture. */
    rememberSecondaryViewsWidth(width?: number): void {
        const currentWidth = width ?? this.secondaryViewsModel?.state.get().width;
        if (currentWidth === undefined) return;
        uiPreferences.write(SECONDARY_VIEWS_WIDTH_KEY, currentWidth);
    }

    /** Set the active panel. Delegates to the controlled setState (which fires
     *  onPanelExpanded + panelExpanded). */
    setActivePanel(panel: string): void {
        this.setSecondaryViewsState({ activePanel: panel });
    }

    /** Expand a secondary panel. Accepts a BARE panel-type id (resolved to the
     *  owning editor's composite key) or an already-composite key (passed
     *  through). Models call this with their bare panel id; since every current
     *  multi-instance concern (`git-changes`) has no `expandPanel` caller, the
     *  first-owner resolution is unambiguous in practice. A future multi-owner
     *  panel that calls `expandPanel` should pass the composite key. */
    expandPanel(panelId: string): void {
        if (!panelId) return;
        if (isCompositePanelKey(panelId)) {
            this.setActivePanel(panelId);
            return;
        }
        const owner = this.editors.find((e) => e.secondaryView?.includes(panelId));
        if (!owner) return;
        this.setActivePanel(panelKey(owner.id, panelId));
    }

    /** Force the sidebar open when a mandatory panel is present, and
     *  auto-initialize the Explorer panel for a panel editor opened from local
     *  disk. Called from the lifecycle points that recompute `hasSidebar`
     *  (attach / detach / onEditorPanelsChanged) so opening a Link/Archive/etc.
     *  editor force-opens the sidebar even on the initial attach.
     *  `setStateQuiet` avoids re-firing `secondaryViewsToggled`; the model's own
     *  subscription bumps version. */
    private _enforceMandatoryOpen(): void {
        if (this.sidebarMandatory) {
            this.ensureSecondaryViewsModel().setStateQuiet({ open: true });
        }
        this._maybeAutoInitExplorer();
        this._enforceActivePanelExpanded();
        this._enforceEmptyPanelPageClose();
    }

    composedPanels(): { key: string; panelId: string }[] {
        return this.panelEditors.flatMap((editor) =>
            ((editor.state.get() as { secondaryView?: string[] }).secondaryView ?? [])
                .map((panelId) => ({ key: panelKey(editor.id, panelId), panelId })),
        );
    }

    applySidebarDescriptor(descriptor: NonNullable<PageDescriptor["sidebar"]>): void {
        const nav = this.ensureSecondaryViewsModel();
        nav.setStateQuiet({ open: descriptor.open, width: descriptor.width });
        const panels = this.composedPanels();
        this.activePanel = resolveActivePanel(descriptor.activePanel, panels);
        if (!panels.length) nav.setStateQuiet({ open: false, activePanel: "" });
    }

    private _enforceEmptyPanelPageClose(): void {
        const panels = this.composedPanels();
        if (panels.length) {
            this.hadPanels = true;
            return;
        }
        if (!this.hadPanels || this.mainEditor || this.emptyPanelCloseScheduled) return;

        this.emptyPanelCloseScheduled = true;
        afterDispatch(() => {
            this.emptyPanelCloseScheduled = false;
            if (this.mainEditor || this.composedPanels().length) return;
            void this.close();
        });
    }

    /** Invariant: whenever the sidebar has panels, exactly one is expanded — no
     *  empty sidebar space. If the current `activePanel` doesn't resolve to a
     *  present panel (e.g. the seed "explorer" on a page with no Explorer, or the
     *  previously-active panel's editor was detached), expand the first available
     *  panel. `panelEditors` orders Explorer first, so an Explorer (when present)
     *  is preferred; otherwise the next declared contributor is expanded.
     *  No-op when there are no panels — leaving the seed untouched so a last-panel
     *  detach doesn't resurrect the sidebar. */
    private _enforceActivePanelExpanded(): void {
        const panels = this.composedPanels();
        if (!panels.length) return; // no panels — nothing to keep expanded

        const resolved = resolveActivePanel(this.activePanel, panels);
        if (resolved !== this.activePanel) this.setActivePanel(resolved);
    }

    /** Auto-create an Explorer alongside a mandatory sidebar (implementation in
     *  editors/explorer/page-explorer.ts). Deferred to a microtask + guarded by
     *  `findExplorer()` so a persisted Explorer re-attached during session
     *  restore is never duplicated (all restore attaches run synchronously
     *  before the microtask fires). */
    private _autoInitExplorerQueued = false;

    private _maybeAutoInitExplorer(): void {
        if (this._autoInitExplorerQueued) return;
        if (!this.sidebarMandatory) return;
        if (this.findExplorer()) return;
        if (!explorerRootForPanels(this)) return;
        this._autoInitExplorerQueued = true;
        queueMicrotask(() => {
            this._autoInitExplorerQueued = false;
            void autoInitExplorer(this);
        });
    }

    // ── Explorer helpers ─────────────────────────────────────────────

    /** Find the Explorer in editors[]. */
    findExplorer(): EditorModel | undefined {
        return this.editors.find(
            (m) => m.editorId === InternalEditorIds.explorer,
        );
    }

    // ── SecondaryViewsModel ───────────────────────────────────────────

    /** Lazy-create SecondaryViewsModel on first access. */
    ensureSecondaryViewsModel(): SecondaryViewsModel {
        if (!this.secondaryViewsModel) {
            const initialWidth = this.seedSecondaryViewsWidth
                ? uiPreferences.readNumber(SECONDARY_VIEWS_WIDTH_KEY, MIN_WIDTH, MAX_WIDTH)
                    ?? DEFAULT_WIDTH
                : DEFAULT_WIDTH;
            this.secondaryViewsModel = new SecondaryViewsModel(initialWidth);
            // Carry the current activePanel seed into the new model.
            this.secondaryViewsModel.setStateQuiet({ activePanel: this._activePanel });
            // Bump version so UI knows sidebar exists. Persistence subscription
            // is in PagesModel.attachPage — it watches page.state for save
            // triggers, so navigator mutations ride the same channel.
            this.subscriptions.add(this.secondaryViewsModel.state.subscribe(() => {
                this.state.update((s) => { s.version++; });
            }));
            this.state.update((s) => { s.hasSidebar = true; });
        }
        return this.secondaryViewsModel;
    }

    // ── Navigator toggle ─────────────────────────────────────────────

    /** Toggle the SecondaryViews panel. Creates an ExplorerEditor if needed —
     *  implementation in editors/explorer/page-explorer.ts. */
    async toggleNavigator(pipe?: IContentPipe | null, filePath?: string, options?: { rootPath?: string }): Promise<void> {
        if (this.isInert) return;
        return togglePageNavigator(this, pipe, filePath, options);
    }

    /** Whether the navigator can be opened. */
    canOpenNavigator(pipe?: IContentPipe | null, filePath?: string): boolean {
        if (this.isInert) return false;
        if (this.findExplorer()) return true;
        if (this.secondaryViewsModel) return true;
        if (pipe && isFileBackedPipe(pipe)) return true;
        if (filePath) return true;
        return false;
    }

    // ── Close ────────────────────────────────────────────────────────

    /** One close at a time: a second request joins the question already asked. */
    private pendingClose?: Promise<boolean>;
    private pendingRelease?: { readonly reason: EditorReleaseReason; readonly answer: Promise<boolean> };

    /**
     * Close this page (tab). Iterates panel-contributing editors first, then
     * the main editor. Cancellation on any modified
     * editor aborts the close while leaving the page visible.
     */
    close(): Promise<boolean> {
        this.pendingClose ??= this.runClose().finally(() => { this.pendingClose = undefined; });
        return this.pendingClose;
    }

    private async runClose(): Promise<boolean> {
        if (this.recovery) {
            if (!(await this.recovery.authorizeClose(() => this.confirmRelease()))) return false;
            this.onClose?.();
            return true;
        }
        if (!canCloseNormal(this)) return false;
        if (this.restore.isRestoring) {
            this.restore.cancel();
            this.onClose?.();
            return true;
        }
        if (!(await this.confirmRelease())) return false;
        this.onClose?.();
        return true;
    }

    /** Whether `confirmRelease()` would ask the user anything. Unlike `modified`, it reads the main
     *  editor through its host, the same object `confirmRelease()` asks. */
    get needsReleaseConfirmation(): boolean {
        return this.needsReleaseConfirmationFor("normal");
    }

    needsReleaseConfirmationFor(reason: EditorReleaseReason): boolean {
        if (this.recovery) return this.modified;
        if (this.pinSide === "right" || this.restore.isRestoring) return false;
        return this.editors.some((editor) => editor.needsReleaseConfirmation(reason));
    }

    confirmRelease(reason: EditorReleaseReason = "normal"): Promise<boolean> {
        const pending = this.pendingRelease;
        // A pending "normal" question is the stricter one, so a quit may join it; never the reverse.
        if (pending && (pending.reason === reason || pending.reason === "normal")) return pending.answer;
        const answer: Promise<boolean> = this.runConfirmRelease(reason).finally(() => {
            if (this.pendingRelease?.answer === answer) this.pendingRelease = undefined;
        });
        this.pendingRelease = { reason, answer };
        return answer;
    }

    private async runConfirmRelease(reason: EditorReleaseReason): Promise<boolean> {
        if (this.recovery) {
            return !this.modified || await ui.confirm(t("editors.restoreFailedDiscard"), undefined, this) === "Yes";
        }
        if (this.pinSide === "right") return false;
        if (this.restore.isRestoring) return true;
        // A first edit that still waits in a frame does not show in `modified` yet.
        const pull = pullEditorsEdits(this.editors);
        if (pull) {
            await pull;
            if (this.pageDisposed) return false;
        }
        // Panel-contributing editors first.
        for (const editor of this.editors) {
            if (editor.id === this._mainEditorId) continue;
            if (!editor.needsReleaseConfirmation(reason)) continue;
            const released = await this.leave.ask(editor, reason);
            if (!released) return false;
        }
        // Main editor last — closing it commits to closing the page tab.
        const main = this.mainEditor;
        if (main && main.needsReleaseConfirmation(reason)) {
            const released = await this.leave.ask(main, reason);
            if (!released) return false;
        }
        return true;
    }

    // ── Persistence ──────────────────────────────────────────────────

    /**
     * Build the page's serialized descriptor. Consumed by PagesPersistenceModel.saveState,
     * PageTab.getDragData, and PageTransfer.
     */
    getDescriptor(): PageDescriptor {
        if (this.recovery) return this.recovery.descriptor;
        const navState = this.secondaryViewsModel?.state.get();
        const history = this.history.snapshot();
        return {
            id: this.id,
            pinned: this.pinned,
            pinSide: this.pinSide,
            popoverSize: this.popoverSize,
            modified: this.modified,
            ...(this._sourceSession ? { sourceSession: this._sourceSession } : {}),
            mainEditorId: this._mainEditorId,
            editors: this.editors.map((e) => e.getRestoreData()),
            sidebar: this.secondaryViewsModel
                ? {
                    open: navState?.open ?? true,
                    width: navState?.width ?? 240,
                    activePanel: this.activePanel,
                }
                : undefined,
            ...(history.back.length ? { historyBack: [...history.back] } : {}),
            ...(history.forward.length ? { historyForward: [...history.forward] } : {}),
        };
    }

    assignMain(id: string | null): void {
        if (this.isInert) return;
        this._mainEditorId = id;
        this.state.update((s) => { s.mainEditorId = id; });
    }

    /** Flush every editor; one failure does not stop the others, the first one is then thrown. The window-level
     *  descriptor is written by PagesPersistenceModel separately. */
    async saveState(): Promise<void> {
        const pull = pullEditorsEdits(this.editors);
        if (pull) await pull;
        const results = await Promise.allSettled(this.editors.map(async (e) => e.saveState?.()));
        const failed = results.find((result) => result.status === "rejected");
        if (failed) throw failed.reason;
    }

    // ── Cleanup ──────────────────────────────────────────────────────

    async dispose(): Promise<void> {
        this.restore.cancel();
        await this.recovery?.cancel();
        this.pageDisposed = true;
        // Notify before anything is torn down, so a subscriber can still read the page it is
        // releasing state for. Guarded because dispose() has no early return of its own.
        if (!this.disposedNotified) {
            this.disposedNotified = true;
            this.disposed.send(undefined);
        }
        await this.drainDeferredEditorCleanup();
        // Defensively drain slice subscriptions before disposing editors.
        this.subscriptions.dispose();
        this._editorSubs.clear();

        for (const editor of this.editors) {
            editor.setPage(null);
            try {
                await editor.dispose();
                await editorCache.deleteFiles(editor.id);
            } catch (error) {
                console.warn("[page] editor cleanup:", error);
            }
        }
        this.editors.length = 0;
        this._mainEditorId = null;

        this.secondaryViewsModel?.dispose();
        this.secondaryViewsModel = null;
        this.disposed.dispose();
        this.mainEditorChanged.dispose();
        await this.recovery?.disposeAfterClose();
        // No page-level cache file; per-editor caches were cleaned in the
        // loop above.
    }
}
