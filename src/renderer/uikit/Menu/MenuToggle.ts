import { openMenu, type MenuAttachOptions, type MenuHandle } from "./attach-menu";

/** The open menu of a button. A second press on the same button closes it; another button opens there. */
export class MenuToggle {
    private open: { handle: MenuHandle; anchor: Element } | undefined;

    public toggle(anchor: Element, options: MenuAttachOptions): void {
        const same = this.isOpenAt(anchor);
        this.close();
        if (!same) this.open = { anchor, handle: openMenu(anchor, this.tracked(options)) };
    }

    /** For a menu that is built after an `await`. */
    public isOpenAt(anchor: Element): boolean {
        return this.open?.anchor === anchor;
    }

    /** Refreshes the open menu; `build` does not run while the menu is closed. */
    public update(build: () => MenuAttachOptions): void {
        this.open?.handle.update(this.tracked(build()));
    }

    public close(): void {
        const open = this.open;
        this.open = undefined;
        open?.handle.dispose();
    }

    public dispose(): void {
        this.close();
    }

    private tracked(options: MenuAttachOptions): MenuAttachOptions {
        return {
            ...options,
            // The menu closed itself: by Escape, an outside press or an item.
            onClose: () => {
                this.open = undefined;
                options.onClose?.();
            },
        };
    }
}
