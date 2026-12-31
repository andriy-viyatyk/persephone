import { Popover, type Anchor, type PopoverProps } from "@persephone-ui/core";
import { nameElement } from "../shared/name-element";
import { setData } from "../shared/set-data";
import type { IMountableView } from "../shared/vanilla-view";

export interface PopoverViewProps extends Omit<PopoverProps, "content"> {
    name: string;
    type?: string;
    /** The page it belongs to: agents and tests find by it whose popover this is. */
    pageId?: string;
    /** `false`: the content scrolls by itself, or not at all. */
    scroll?: boolean;
    /** Distance to what it is open at. */
    gap?: number;
    /** Called every time it opens. The view may take the host as its root; it is disposed when the popover closes. */
    view: (host: HTMLElement) => IMountableView;
}

/** The popover of the kit with a view in it that lives only while it is open. */
export class PopoverView extends Popover {
    private readonly host: HTMLElement;
    private readonly createView: PopoverViewProps["view"];
    private view: IMountableView | undefined;
    private isSetting = false;

    public constructor({ name, type = "popover", pageId, scroll = true, gap, view, onClose, ...props }: PopoverViewProps) {
        const host = document.createElement("div");
        host.className = "popover-content";
        host.dataset.part = "content";
        host.toggleAttribute("data-scroll", scroll);
        super({ ...props, content: host, onClose: () => { if (!this.isSetting) onClose?.(); } });
        this.host = host;
        if (gap !== undefined) this.gap = gap;
        this.createView = view;
        nameElement(this, type, name);
        setData(this.root.dataset, "pageId", pageId);
    }

    /** For a page that keeps in its state whether it is open: `onClose` is for the user only. */
    public setOpen(open: boolean, at?: Anchor): void {
        if (open === this.isOpen) return;
        this.isSetting = true;
        if (open) this.open(at);
        else this.close();
        this.isSetting = false;
    }

    /** The view is made when the popover is on the screen, so that it can measure itself and take the focus. */
    protected override afterOpen(): void {
        const view = this.createView(this.host);
        this.view = view;
        if (view.root !== this.host) this.host.append(view.root);
        view.mount();
        super.afterOpen();
    }

    protected override onClosed(): void {
        super.onClosed();
        this.view?.dispose();
        this.view = undefined;
        this.host.replaceChildren();
    }
}
