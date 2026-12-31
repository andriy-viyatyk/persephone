import type { GroupSplitter } from "./GroupSplitter";

/**
 * The dark ground between the panels of the two pages; their slots bring no distance of their own there. The same as `--pk-gap-panels` of the kit:
 * a number here, because it is needed at every resize.
 */
const GAP = 6;
const MIN_WIDTH = 100;

/**
 * Positions two sibling page placeholders around a vertical splitter. The
 * placeholders stay under the manager root to avoid reloading iframes/webviews.
 */
export class SplitLayout {
    paused = false;
    private widthK = 0.5;
    private readonly observer: ResizeObserver;
    private disposed = false;

    constructor(
        private readonly container: HTMLDivElement,
        private readonly leftPane: HTMLDivElement,
        private readonly rightPane: HTMLDivElement,
        private readonly splitterView: GroupSplitter,
    ) {
        this.observer = new ResizeObserver(this.handleResize);
        try {
            this.observer.observe(container);
            this.applyLayout();
        } catch (error) {
            this.observer.disconnect();
            throw error;
        }
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.observer.disconnect();
    }

    /** Re-apply the current layout after compare mode restores grouped styles. */
    reapplyLayout(): void {
        this.applyLayout();
    }

    moveTo(left: number): void {
        const available = this.getAvailableWidth();
        this.widthK = Math.max(MIN_WIDTH, Math.min(available - MIN_WIDTH, left)) / available;
        this.applyLayout();
    }

    reset(): void {
        this.widthK = 0.5;
        this.applyLayout();
    }

    private getAvailableWidth(): number {
        return this.container.clientWidth - GAP;
    }

    private applyLayout(): void {
        const available = this.getAvailableWidth();
        const leftWidth = Math.max(MIN_WIDTH, Math.min(available - MIN_WIDTH, available * this.widthK));

        this.leftPane.style.left = "0";
        this.leftPane.style.width = `${leftWidth}px`;
        this.splitterView.root.style.left = `${leftWidth}px`;
        this.rightPane.style.left = `${leftWidth + GAP}px`;
        this.rightPane.style.right = "0";
        this.rightPane.style.width = "";
    }

    private readonly handleResize = (): void => {
        if (!this.paused) this.applyLayout();
    };
}
