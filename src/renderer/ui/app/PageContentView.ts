import type { EditorModelInstance as EditorModel } from "../../editors/base/EditorModel";
import { CompareEditor } from "../../editors/compare/CompareEditor";
import type { TextFileModel } from "../../editors/content-host/TextFileModel";
import { pages } from "../../api/pages";
import type { PageModel } from "../../api/pages/PageModel";
import { pageLoadState, retryPageLoad, subscribePageLoadState } from "../../api/pages/page-load-state";
import { SecondaryViewsView } from "../../editors/base/secondary-views/SecondaryViewsView";
import { afterDispatch } from "../../core/state/dispatch";
import { guard } from "../../core/utils/guard";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { createOrnamentElement } from "../../theme/Ornament";
import { RenderEditorView } from "./RenderEditorView";
import { PageLoadingShellView } from "../../components/pipe-status/PageLoadingShellView";
import "./Pages.css";

export interface PageContentProps { pageId: string; }

export class PageContentView extends VanillaView<PageContentProps> {
    private page: PageModel | undefined;
    private pageSubscription: (() => void) | undefined;
    private loadSubscription: (() => void) | undefined;
    /** The right page of a compare: its document can fail too. */
    private compareSubscription: (() => void) | undefined;
    private compareRight: PageModel | undefined;
    private navSubscription: (() => void) | undefined;
    private navModel: PageModel["secondaryViewsModel"] | undefined;
    private secondaryView: SecondaryViewsView | undefined;
    private contentRoot: HTMLElement | undefined;
    private renderEditor: RenderEditorView | undefined;
    private loadingShell: PageLoadingShellView | undefined;
    /** The page object the shell is bound to: startup restore replaces a placeholder under the same id. */
    private loadingShellPage: PageModel | undefined;
    private contentIdentity: string | undefined;
    private compareView: CompareEditor | undefined;
    private live = true;

    public constructor(props: PageContentProps) {
        super(props);
        this.root.style.display = "contents";
    }

    protected onMount(): void {
        this.own(() => { this.live = false; });
        this.own(pages.state.subscribe(
            () => this.sync(),
            (state) => ({
                pages: state.pages,
                leftRight: state.leftRight,
                rightLeft: state.rightLeft,
                compareGroups: state.compareGroups,
            }),
        ));
        this.sync();
    }

    protected onDispose(): void {
        this.pageSubscription?.();
        this.loadSubscription?.();
        this.navSubscription?.();
        this.watchCompare(undefined);
        this.pageSubscription = undefined;
        this.loadSubscription = undefined;
        this.navSubscription = undefined;
        this.clearCompare();
        this.clearLoadingShell();
        this.clearContent();
        this.clearSecondary();
    }

    private sync(): void {
        if (!this.live) return;
        const page = pages.query.findPage(this.props.pageId) ?? undefined;
        if (page !== this.page) {
            this.pageSubscription?.();
            this.pageSubscription = page ? this.ownSubscription(page.state.subscribe(() => this.sync())) : undefined;
            this.loadSubscription?.();
            this.loadSubscription = page ? this.ownSubscription(subscribePageLoadState(page, () => this.sync())) : undefined;
            this.navSubscription?.();
            this.navSubscription = undefined;
            this.navModel = undefined;
            this.page = page;
        }
        if (!page) {
            this.watchCompare(undefined);
            this.clearCompare();
            this.clearLoadingShell();
            this.clearContent();
            this.clearSecondary();
            return;
        }
        const compareInfo = pages.query.isInCompareMode(page.id);
        // A failed restore has no sidebar.
        if (page.restore.state.get().status !== "ready") {
            this.watchCompare(undefined);
            this.clearCompare();
            this.clearSecondary();
            this.syncLoadingShell(page);
            return;
        }
        if (compareInfo.active) {
            const isLeft = compareInfo.leftId === page.id && !!compareInfo.rightId;
            const right = isLeft ? pages.query.findPage(compareInfo.rightId as string) ?? undefined : undefined;
            this.watchCompare(right);
            const failed = right ? [page, right].find((side) => pageLoadState(side).status !== "ready") : undefined;
            if (failed) {
                this.clearCompare();
                this.clearSecondary();
                this.syncLoadingShell(failed);
                return;
            }
            this.clearLoadingShell();
            this.clearContent();
            this.clearSecondary();
            if (compareInfo.leftId === page.id && compareInfo.rightId) {
                const leftHost = pages.query.getTextFileHost(compareInfo.leftId);
                const rightHost = pages.query.getTextFileHost(compareInfo.rightId);
                if (leftHost && rightHost) this.updateCompare(leftHost, rightHost, compareInfo.leftId);
                else this.clearCompare();
            } else this.clearCompare();
            return;
        }
        this.watchCompare(undefined);
        this.clearCompare();
        // The document was never read: the shell replaces the editor, the sidebar stays.
        if (pageLoadState(page).status !== "ready") {
            this.syncSecondary(page);
            this.syncLoadingShell(page);
            return;
        }
        this.clearLoadingShell();
        this.syncSecondary(page);
        this.syncContent(page.mainEditor);
    }

    private watchCompare(page: PageModel | undefined): void {
        if (page === this.compareRight) return;
        this.compareSubscription?.();
        this.compareRight = page;
        this.compareSubscription = page ? this.ownSubscription(subscribePageLoadState(page, () => this.sync())) : undefined;
    }

    private syncSecondary(page: PageModel): void {
        if (!page.state.get().hasSidebar) {
            this.navModel = undefined;
            this.navSubscription?.();
            this.navSubscription = undefined;
            this.clearSecondary();
            return;
        }
        const nav = page.ensureSecondaryViewsModel();
        if (this.navModel !== nav) {
            this.navSubscription?.();
            this.navModel = nav;
            this.navSubscription = this.ownSubscription(nav.state.subscribe(() => this.sync()));
        }
        const state = nav.state.get();
        if (!state.open) {
            this.clearSecondary();
            return;
        }
        // The panels of a document that was never read would show it as empty.
        const views = page.panelEditors.filter((editor) => !editor.contentHost?.loadError);
        // The sidebar model outlives its panels (e.g. leaving Archive view for a board editor);
        // with no panel left there is nothing to show, so render no sidebar rather than an empty one.
        if (!views.length) {
            this.clearSecondary();
            return;
        }
        const props = {
            views,
            nav,
            onActivatePanel: this.activatePanel,
            onResizeWidth: this.resizeWidth,
        };
        if (!this.secondaryView) {
            this.secondaryView = this.child(new SecondaryViewsView(props));
            // The sidebar is a left-hand column, and its position here is pure DOM order —
            // nothing in Pages.css reorders these children. Appending would put it AFTER an
            // editor that is already mounted, which is exactly what happens when the sidebar
            // is opened on a page that started without one: it would render on the right and
            // only jump left on the next navigation, when the content is rebuilt after it.
            this.root.insertBefore(this.secondaryView.root, this.contentRoot ?? null);
            this.secondaryView.mount();
        } else {
            // Hand the props down on every sync rather than guarding on the panel-editor
            // list: one panel-contributing model can change its OWN `secondaryView` id list
            // without `panelEditors` or the nav model changing at all — a single
            // Explorer and its attached panel editors contribute those panels. Guarding here meant
            // clicking Search or Boards on a freshly created folder page wrote and persisted
            // the state but rendered nothing, until a later mount happened to see the panels
            // already present. SecondaryViewsView does its own change detection,
            // so an unconditional update costs a short array compare and a key check.
            this.secondaryView.update(props);
        }
    }

    private clearSecondary(): void {
        const view = this.secondaryView;
        if (!view) return;
        this.secondaryView = undefined;
        void guard("Failed to dispose secondary views", () => this.releaseChild(view));
    }

    private readonly activatePanel = (panelId: string): void => {
        this.page?.setSecondaryViewsState({ activePanel: panelId });
    };

    private readonly resizeWidth = (width: number): void => {
        this.page?.setSecondaryViewsState({ width });
        this.page?.rememberSecondaryViewsWidth(width);
    };

    private syncContent(editor: EditorModel | null): void {
        const identity = editor ? `${editor.id}:${editor.showBackgroundOrnament ? "ornament" : "plain"}` : "empty";
        if (identity === this.contentIdentity) {
            if (editor) this.renderEditor?.update({ model: editor });
            return;
        }
        this.clearContent();
        this.contentIdentity = identity;
        if (!editor) {
            const empty = document.createElement("div");
            empty.className = "pk-panel empty-page-root";
            empty.dataset.name = "page-empty";
            empty.append(this.ornamentWrapper());
            this.contentRoot = empty;
            this.root.append(empty);
            return;
        }
        const editorContainer = document.createElement("div");
        editorContainer.className = "page-editor-container scroll-container";
        editorContainer.dataset.name = "page-editor";
        this.renderEditor = new RenderEditorView({ model: editor });
        editorContainer.append(this.renderEditor.root);
        if (editor.showBackgroundOrnament) {
            const area = document.createElement("div");
            area.className = "pk-panel ornament-page-area";
            area.append(this.ornamentWrapper(), editorContainer);
            this.contentRoot = area;
            this.root.append(area);
        } else {
            editorContainer.classList.add("pk-panel");
            this.contentRoot = editorContainer;
            this.root.append(editorContainer);
        }
        this.renderEditor.mount();
    }

    private syncLoadingShell(page: PageModel): void {
        if (this.loadingShell && this.loadingShellPage === page) return;
        this.clearContent();
        this.clearLoadingShell();
        this.loadingShell = new PageLoadingShellView({
            page,
            onClose: () => { void page.close(); },
            onRetry: () => retryPageLoad(page),
        });
        this.loadingShell.root.classList.add("pk-panel");
        this.loadingShellPage = page;
        this.contentRoot = this.loadingShell.root;
        this.root.append(this.loadingShell.root);
        this.loadingShell.mount();
    }

    private clearLoadingShell(): void {
        const view = this.loadingShell;
        if (!view) return;
        this.loadingShell = undefined;
        this.loadingShellPage = undefined;
        void guard("Failed to dispose page loading shell", () => {
            try {
                view.dispose();
            } finally {
                view.root.remove();
            }
        });
        if (this.contentRoot === view.root) this.contentRoot = undefined;
    }

    private ornamentWrapper(): HTMLDivElement {
        const wrapper = document.createElement("div");
        wrapper.className = "ornament-wrapper";
        wrapper.append(createOrnamentElement());
        return wrapper;
    }

    private clearContent(): void {
        const view = this.renderEditor;
        this.renderEditor = undefined;
        if (view) {
            void guard("Failed to dispose editor", () => {
                try {
                    view.dispose();
                } finally {
                    view.root.remove();
                }
            });
        }
        this.contentRoot?.remove();
        this.contentRoot = undefined;
        this.contentIdentity = undefined;
    }

    private updateCompare(model: TextFileModel, groupedModel: TextFileModel, leftPageId: string): void {
        if (!this.compareView) {
            // clearCompare owns retired compare views; child() would retain every old view.
            this.compareView = new CompareEditor({ model, groupedModel, leftPageId });
            this.root.append(this.compareView.root);
            this.compareView.mount();
        } else {
            this.compareView.update({ model, groupedModel, leftPageId });
        }
    }

    private clearCompare(): void {
        const view = this.compareView;
        if (!view) return;
        this.compareView = undefined;
        view.root.remove();
        afterDispatch(() => {
            void guard("Failed to dispose compare editor", () => view.dispose());
        });
    }
}
