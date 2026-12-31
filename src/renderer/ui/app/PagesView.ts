import { AppPageManagerView, type AppPageManagerProps } from "../../components/page-manager/AppPageManagerView";
import { isDrawnBehind } from "../../core/utils/offstage";
import { pages } from "../../api/pages";
import type { OpenFilesState } from "../../api/pages/PagesModel";
import { VanillaView } from "../../view/vanilla-view";
import { PageContentView } from "./PageContentView";
import "./Pages.css";
import { isBehindLayers } from "@persephone-ui/core";

type PagesProjection = Pick<OpenFilesState, "pages" | "ordered" | "leftRight" | "rightLeft" | "compareGroups" | "popoverPageId">;

/** What lies above the pages, in their element, and is none of them: the cover while work runs, and the kit's x above an input. */
const ABOVE_PAGES = ".pk-progress-cover, [data-no-layer]";

export class PagesView extends VanillaView<object> {
    private readonly manager: AppPageManagerView;
    private popoverId: string | undefined;
    private popoverListenersActive = false;
    private activeElementFrame: number | undefined;
    private readonly onPopoverPointerDown = (event: PointerEvent): void => {
        this.closeForHostTarget(event.target);
    };
    private readonly onPopoverFocusIn = (event: FocusEvent): void => {
        this.scheduleActiveElementCheck();
        this.closeForHostTarget(event.target);
    };
    private readonly onPopoverWindowBlur = (): void => this.scheduleActiveElementCheck();
    private readonly onPopoverKeyDown = (event: KeyboardEvent): void => {
        if (event.key === "Escape" && !event.defaultPrevented && !isBehindLayers(document.body)) pages.closePopover();
    };

    public constructor(props: object) {
        const projection = PagesView.selectState(pages.state.get());
        const manager = new AppPageManagerView(PagesView.managerProps(projection));
        super(props, manager.root);
        this.manager = this.child(manager);
        this.popoverId = projection.popoverPageId;
    }

    protected onMount(): void {
        this.manager.mount();
        this.bind(
            pages.state,
            PagesView.selectState,
            (projection) => this.applyProjection(projection),
        );
        this.own(() => this.setPopoverListeners(false));
    }

    private static selectState(state: OpenFilesState): PagesProjection {
        return {
            pages: state.pages,
            ordered: state.ordered,
            leftRight: state.leftRight,
            rightLeft: state.rightLeft,
            compareGroups: state.compareGroups,
            popoverPageId: state.popoverPageId,
        };
    }

    private static managerProps(projection: PagesProjection): AppPageManagerProps {
        const activePage = projection.ordered[projection.ordered.length - 1];
        const groupedActiveId = activePage
            ? pages.query.getGroupedPage(activePage.id)?.id
            : undefined;
        return {
            pageIds: projection.pages.map((page) => page.id),
            activeId: activePage?.id ?? "",
            groupedActiveId,
            grouping: projection.leftRight,
            compareModeIds: projection.compareGroups,
            rightPinnedIds: new Set(projection.pages
                .filter((page) => pages.query.isRightPinned(page.id))
                .map((page) => page.id)),
            popoverId: projection.popoverPageId,
            getPopoverSize: (id) => pages.state.get().pages.find((page) => page.id === id)?.popoverSize,
            onPopoverResize: (id, size) => pages.setPopoverSize(id, size),
            pageView: PageContentView,
        };
    }

    private applyProjection(projection: PagesProjection): void {
        const previousPopoverId = this.popoverId;
        const nextPopoverId = projection.popoverPageId;
        this.manager.update(PagesView.managerProps(projection));
        this.popoverId = nextPopoverId;
        this.setPopoverListeners(nextPopoverId !== undefined);

        pages.popoverTransitioned(previousPopoverId, nextPopoverId);
    }

    private setPopoverListeners(active: boolean): void {
        if (active === this.popoverListenersActive) return;
        this.popoverListenersActive = active;
        if (active) {
            document.addEventListener("pointerdown", this.onPopoverPointerDown);
            document.addEventListener("focusin", this.onPopoverFocusIn);
            document.addEventListener("keydown", this.onPopoverKeyDown);
            window.addEventListener("blur", this.onPopoverWindowBlur);
            return;
        }

        document.removeEventListener("pointerdown", this.onPopoverPointerDown);
        document.removeEventListener("focusin", this.onPopoverFocusIn);
        document.removeEventListener("keydown", this.onPopoverKeyDown);
        window.removeEventListener("blur", this.onPopoverWindowBlur);
        if (this.activeElementFrame !== undefined) {
            window.cancelAnimationFrame(this.activeElementFrame);
            this.activeElementFrame = undefined;
        }
    }

    private closeForHostTarget(target: EventTarget | null): void {
        if (!(target instanceof Node)) return;
        const appRoot = this.root.closest(".app-root");
        if (!appRoot || !appRoot.contains(target)) return;
        const popoverSlot = this.popoverId
            ? this.manager.getSlotElement(this.popoverId)
            : undefined;
        const rightPageTabs = appRoot.querySelector('[data-name="right-page-tabs"]');
        if (popoverSlot?.contains(target) || rightPageTabs?.contains(target)) return;
        if (target instanceof Element && target.closest(ABOVE_PAGES)) return;
        // Automation's input in a page drawn behind moves the focus there for a moment; the user did not.
        if (target instanceof Element && isDrawnBehind(target)) return;
        pages.closePopover();
    }

    private scheduleActiveElementCheck(): void {
        if (this.activeElementFrame !== undefined || !this.popoverId) return;
        this.activeElementFrame = window.requestAnimationFrame(() => {
            this.activeElementFrame = undefined;
            const activeElement = document.activeElement;
            if (!(activeElement instanceof HTMLElement)) return;
            const tagName = activeElement.tagName.toLowerCase();
            if (tagName !== "iframe" && tagName !== "webview") return;
            this.closeForHostTarget(activeElement);
        });
    }
}
