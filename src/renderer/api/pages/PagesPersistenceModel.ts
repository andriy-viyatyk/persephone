import { EditorId } from "../../../shared/editor-ids";
import type { PagesModel } from "./PagesModel";
import type {
    PageDescriptor,
    WindowState,
} from "../../../shared/persistence";
import { openFilesNameTemplate } from "../../../shared/constants";
import { keepAside, readDataFile } from "../../../shared/node/durable-file";
import { decodeBuffer } from "../../core/utils/text-encoding";
import { onDataPath } from "../data-files";
import { readOrKeepAside, reportDamaged, reportLocked, reportSaveFailed } from "../data-file-report";
import { debounce, errMessage } from "../../../shared/utils";
import { t } from "../../../shared/i18n/t";
import { editorRegistry } from "../../editors/base/editorRegistry";
import type { EditorModelInstance as EditorModel } from "../../editors/base/EditorModel";
import { RestoreFailedEditor } from "../../editors/restore-failed/RestoreFailedEditor";
import { attachExplorer } from "../../editors/explorer/page-explorer";
import { windowIdentity } from "../window/window-identity";
import { fs as appFs } from "../fs";
import { editorCache } from "../editor-cache";
import { PageModel } from "./PageModel";
import { RecoveryPlaceholder } from "./RecoveryPlaceholder";
import { normalizePageDescriptor, normalizePinSide, withoutStorybook } from "./descriptor-migrations";
import { parseSourceSession, type SourceSession } from "../../../shared/source-session";

type PageRestoreOptions = { seedSecondaryViewsWidth?: boolean };

type RestoreAttempt = { kind: "restored"; page: PageModel } | { kind: "invalid" } | { kind: "failed"; error: unknown };

/** A page opened out of a private page (`sourceSession.privacy`), or one holding a session-only editor (an incognito or Tor
 *  browser), never reaches the window-state file and is dropped from one written by an older build, so private
 *  pages do not survive a restart. Private browser pages can still be dragged to another window or duplicated
 *  through the in-memory descriptor; a page with the flag cannot. */
const isPersistedPage = (descriptor: PageDescriptor): boolean =>
    // Tolerant of a malformed file entry: `isPageEntry` sorts those out.
    !(parseSourceSession(descriptor?.sourceSession)?.privacy || descriptor?.sessionOnly)
    && !(Array.isArray(descriptor?.editors) && descriptor.editors.some((editor) => !!editor && editorRegistry.isSessionOnly(editor)));

/** An entry of the session file that the restore can work with. One that isn't would end the start of the window. */
const isPageEntry = (entry: PageDescriptor | null): entry is PageDescriptor =>
    typeof entry?.id === "string" && Array.isArray(entry.editors) && entry.editors.every((editor) => !!editor && typeof editor === "object");

/** What a stored or moved page inherited; `sessionOnly` is the field of an older build. */
const descriptorSource = (descriptor: PageDescriptor): SourceSession | undefined => parseSourceSession(
    descriptor.sourceSession ?? (descriptor.sessionOnly ? { privacy: descriptor.sessionOnly } : undefined));

/** A locked session file is worth a longer wait at start than other data: without it the window opens empty. */
const SESSION_READ_RETRIES = 4;
const SESSION_READ_RETRY_MS = 500;
const SESSION_SAVE_DELAY_MS = 500;
/** The longest a change waits for a pause before the window state is written. */
const SESSION_SAVE_MAX_WAIT_MS = 10_000;

/** `undefined`: a blank file. Throws when the text is not a window state, so the file is kept aside. */
function parseWindowState(content: Buffer): Partial<WindowState> | undefined {
    const text = decodeBuffer(content).content;
    if (!text.trim()) return undefined;
    const data = JSON.parse(text) as Partial<WindowState> | null;
    if (!data || !Array.isArray(data.pages)) throw new Error("Not a window state.");
    return data;
}

export class PagesPersistenceModel {
    constructor(private model: PagesModel) {}

    /**
     * False until `restoreState()` has finished. Restore attaches pages one at a
     * time — and `attachPage` subscribes each one to `saveStateDebounced` — so
     * until the final `state.update` commits, a save would serialise an empty or
     * partial page list over the real session.
     *
     * The flag tracks *restore in progress* and nothing else. A descriptor that
     * fails to restore is an expected outcome (a `schemaVersion` bump discards
     * every page by design), and persistence must keep working afterwards, so
     * nothing in `restorePage`/`applyState` may clear it and `init()` sets it in
     * a `finally`.
     */
    private restored = false;

    /** The session file is there and was not read, or it has an entry that is no page: it is kept aside before the first write. */
    private sessionUnread = false;
    private keepFailureReported = false;

    saveState = async (): Promise<void> => {
        if (!this.restored || windowIdentity.isEphemeral) return;
        // A draft is on disk before the state says `modified`. Failures are reported by the draft store.
        await Promise.allSettled(this.model.state.get().pages.flatMap((page) => page.editors)
            .map(async (editor) => editor.contentHost?.drafts.flushOnce()));
        await this.writeState();
    };

    /**
     * Write the window state as it is now. False when the file may not be written: the restore has not
     * finished, or an unread session could not be kept aside. A window that keeps no state answers true.
     */
    writeState = async (): Promise<boolean> => {
        if (windowIdentity.isEphemeral) return true;
        if (!this.restored) return false;

        const { pages, leftRight } = this.model.state.get();
        const pageDescriptors: PageDescriptor[] = this.model.pageTransfer
            .withDeparting(pages.map((p) => p.getDescriptor()))
            .filter(isPersistedPage);
        const written = new Set(pageDescriptors
            .filter((descriptor) => descriptor.movingTo === undefined)
            .map((descriptor) => descriptor.id));
        const activePageId = this.model.query.activePage?.id;
        const storedState: WindowState = {
            schemaVersion: 4,
            pages: pageDescriptors,
            groupings: Array.from(leftRight.entries()).filter(([left, right]) => written.has(left) && written.has(right)),
            activePageId: activePageId && written.has(activePageId) ? activePageId : undefined,
        };

        if (this.sessionUnread && !(await this.keepUnreadSession())) return false;
        await appFs.saveDataFile(
            openFilesNameTemplate,
            JSON.stringify(storedState, null, 4),
        );
        return true;
    };

    /** Another window's state, or `undefined` when it cannot be read; that file is never moved aside. */
    readWindowState = async (windowIndex: number): Promise<Partial<WindowState> | undefined> => {
        const filePath = await appFs.dataFileName(openFilesNameTemplate.replace("{windowIndex}", String(windowIndex)));
        const read = await onDataPath(filePath, () => readDataFile(filePath, parseWindowState));
        return read.status === "ok" ? read.value : undefined;
    };

    private keepUnreadSession = async (): Promise<boolean> => {
        const filePath = await appFs.dataFileName(openFilesNameTemplate);
        try {
            const copy = await onDataPath(filePath, () => keepAside(filePath));
            if (copy) reportDamaged(filePath, copy);
            this.sessionUnread = false;
            return true;
        } catch (error) {
            if (!this.keepFailureReported) {
                this.keepFailureReported = true;
                console.warn("[pages] the session file is not written:", errMessage(error));
                reportSaveFailed(filePath, error);
            }
            return false;
        }
    };

    // The `canRun` gate re-schedules rather than drops, so a save suppressed
    // during restore still runs once restore completes.
    saveStateDebounced = debounce(
        this.saveState, SESSION_SAVE_DELAY_MS, () => this.restored, SESSION_SAVE_MAX_WAIT_MS,
    );

    restoreState = async () => {
        if (windowIdentity.isEphemeral) return;
        const filePath = await appFs.dataFileName(openFilesNameTemplate);
        let read = await onDataPath(filePath, () => readOrKeepAside(filePath, parseWindowState));
        for (let retry = 0; read.status === "locked" && retry < SESSION_READ_RETRIES; retry++) {
            await new Promise<void>((resolve) => setTimeout(resolve, SESSION_READ_RETRY_MS));
            read = await onDataPath(filePath, () => readOrKeepAside(filePath, parseWindowState));
        }
        if (read.status === "locked") {
            this.sessionUnread = true;
            reportLocked(filePath);
        } else if (read.status === "kept") {
            reportDamaged(filePath, read.copy);
        }
        if (read.status !== "ok" || !read.value) return;
        const data = read.value;
        if (data.schemaVersion !== 4) return;
        const entries = (data.pages ?? []).filter(isPageEntry);
        // The others open, and the next save doesn't write over what was left out.
        if (entries.length < (data.pages ?? []).length) this.sessionUnread = true;
        const pages = await this.model.pageTransfer.resolveDeparting(entries.filter(isPersistedPage));
        await this.applyState({ ...data, pages } as WindowState);
    };

    createRestoreFailedPage = (
        descriptor: PageDescriptor,
        error: unknown,
        retry: (page: PageModel) => Promise<void> = (failed) => this.model.pageRecovery.retry(failed.id),
    ): PageModel => {
        const page = new PageModel(descriptor.id);
        page.pinSide = normalizePinSide(descriptor);
        // The placeholder keeps the descriptor, but must not look unmarked.
        page.markSource(descriptorSource(descriptor));
        const main = descriptor.editors.find((editor) => editor.id === descriptor.mainEditorId);
        const candidate = main?.host?.state.title ?? main?.state.title;
        const title = typeof candidate === "string" && candidate ? candidate : t("editors.restoreFailedTitle");
        const originalIds = new Set(descriptor.editors.map((editor) => editor.id.toLowerCase()));
        let id = crypto.randomUUID();
        while (originalIds.has(id.toLowerCase())) id = crypto.randomUUID();
        const editor = new RestoreFailedEditor(id, title, errMessage(error, t("editors.restoreFailedTitle")));
        editor.retry = () => retry(page);
        editor.closePage = () => page.close();
        page.attach(editor);
        page.mainEditor = editor;
        page.recovery = new RecoveryPlaceholder(descriptor);
        page.restore.retry = () => retry(page);
        return page;
    };

    createStartupPlaceholder = (descriptor: PageDescriptor): PageModel => {
        const ids = descriptor.editors.map((editor) => editor.id).filter(Boolean);
        editorCache.protectIds(ids);
        try {
            const page = this.createRestoreFailedPage(descriptor, new Error(t("editors.restoreFailedTitle")),
                (placeholder) => this.model.startupRestore.retryPage(placeholder));
            page.restore.state.update((state) => {
                state.status = "loading";
                state.error = undefined;
            });
            return page;
        } catch (error) {
            editorCache.releaseIds(ids);
            throw error;
        }
    };

    restorePage = async (descriptor: PageDescriptor, options: PageRestoreOptions = {}): Promise<PageModel | null> => {
        const ids = descriptor.editors.map((editor) => editor.id);
        editorCache.protectIds(ids);
        let transferred = false;
        try {
            const result = await this.constructPage(descriptor, options);
            if (result.kind === "restored") return result.page;
            if (result.kind === "invalid") return null;
            const page = this.createRestoreFailedPage(descriptor, result.error);
            transferred = true;
            return page;
        } finally {
            if (!transferred) editorCache.releaseIds(ids);
        }
    };

    constructPage = async (descriptor: PageDescriptor, options: PageRestoreOptions = {}): Promise<RestoreAttempt> => {
        const constructed: EditorModel[] = [];
        let page: PageModel | undefined;
        let failure: unknown;
        let failed = false;
        try {
        const desc = await normalizePageDescriptor(descriptor);
        page = new PageModel(desc.id, {
            seedSecondaryViewsWidth: options.seedSecondaryViewsWidth ?? false,
        });
        page.pinSide = normalizePinSide(desc);
        page.markSource(descriptorSource(desc));
        // Pixel sizes only; a value of 1 or less is a fraction saved by an earlier build and is dropped.
        const popoverSize = desc.popoverSize;
        page.popoverSize = popoverSize
            && Number.isFinite(popoverSize.width)
            && Number.isFinite(popoverSize.height)
            && popoverSize.width > 1 && popoverSize.height > 1
            ? { width: popoverSize.width, height: popoverSize.height, ...(popoverSize.fullHeight === true ? { fullHeight: true } : {}) }
            : undefined;
        page.history.seed({ back: desc.historyBack ?? [], forward: desc.historyForward ?? [] });
        const folderFallbacks: { sourceEditorId: string; folderPath: string }[] = [];

        const editors = await Promise.all(
            desc.editors.map(async (d) => {
                try {
                    const editor = await editorRegistry.restoreFromDescriptor(d, {
                        mainEditorId: desc.mainEditorId,
                        requestFolderFallback: (request) => folderFallbacks.push(request),
                    });
                    if (editor) constructed.push(editor);
                    return editor;
                } catch (err) {
                    console.warn(
                        `[restore] editor ${d.editorId} in page ${desc.id}:`,
                        err,
                    );
                    failed = true;
                    failure = err;
                    return null;
                }
            }),
        );

        if (failed) throw failure;
        for (const editor of editors) {
            if (editor) page.attach(editor);
        }

        const folderFallback = folderFallbacks[0];
        if (folderFallback) {
            if (!page.findExplorer()) {
                await attachExplorer(page, { rootPath: folderFallback.folderPath }, explorer => {
                    constructed.push(explorer);
                });
            }

            const { buildFolderCategoryLink, CategoryEditorModel } = await import(
                "../../editors/category/CategoryEditorModel"
            );
            const category = await editorRegistry.createEditor(
                EditorId.categoryView,
                folderFallback.sourceEditorId,
            );
            constructed.push(category);
            if (!(category instanceof CategoryEditorModel)) {
                throw new Error("Folder View fallback created an unexpected editor.");
            }
            category.initFromLink(
                buildFolderCategoryLink(page, folderFallback.folderPath),
            );
            await category.restore();
            page.attach(category);
        }

        if (
            desc.mainEditorId &&
            page.editors.some((e) => e.id === desc.mainEditorId)
        ) {
            page.assignMain(desc.mainEditorId);
        }

        if (desc.sidebar) {
            page.applySidebarDescriptor(desc.sidebar);
        }

        if (page.editors.length === 0) {
            await page.dispose();
            return { kind: "invalid" };
        }
        return { kind: "restored", page };
        } catch (error) {
            const attached = new Set(page?.editors ?? []);
            if (page) {
                try { await page.dispose(); } catch (disposeError) { console.warn("[restore] page cleanup:", disposeError); }
            }
            for (const editor of constructed) {
                if (attached.has(editor)) continue;
                try { await editor.dispose(); } catch (disposeError) { console.warn("[restore] editor cleanup:", disposeError); }
            }
            return { kind: "failed", error };
        }
    };

    private applyState = async (data: WindowState): Promise<void> => {
        const models = this.model.startupRestore.begin(withoutStorybook(data.pages));
        for (const p of models) this.model.attachPage(p);

        const pagesByZone = this.model.layout.sortByPinSide(models);
        this.model.setPageArrays({ pages: pagesByZone, ordered: [] });

        const nonRight = pagesByZone.filter((page) => !this.model.query.isRightPinned(page.id));
        const normal = nonRight.filter((page) => page.pinSide === undefined);
        const requested = nonRight.find((page) => page.id === data.activePageId);
        const active = requested ?? normal.at(-1) ?? nonRight.at(-1);
        const orderedModels = active
            ? [...nonRight.filter((page) => page !== active), active]
            : [];
        this.model.setPageArrays({ ordered: orderedModels });

        if (data.groupings && Array.isArray(data.groupings)) {
            data.groupings.forEach((el) => {
                if (Array.isArray(el) && el.length === 2) {
                    if (this.model.query.isRightPinned(el[0]) || this.model.query.isRightPinned(el[1])) return;
                    this.model.layout.group(el[0], el[1]);
                }
            });
            this.model.layout.fixGrouping();
        }
        if (!nonRight.length) this.model.lifecycle.addEmptyPage();
    };

    /**
     * Initialize pages: restore from storage. Called from app.initPages() during bootstrap.
     * Launch inputs are opened later by the app bootstrap after event registration.
     */
    init = async () => {
        try {
            if (!windowIdentity.isEphemeral) await this.restoreState();
        } finally {
            this.restored = true;
        }
    };
}
