import { Popover, type Anchor, type PopoverContent, type PopoverProps } from "@persephone-ui/core";
import { nameElement } from "../view/name-element";
import { setData } from "../view/set-data";
import type { IMountableView } from "../view/vanilla-view";

export interface PopoverViewProps extends Omit<PopoverProps, "content"> {
    name: string;
    type?: string;
    /** The page it belongs to: agents and tests find by it whose popover this is. */
    pageId?: string;
    /** `false`: the content scrolls by itself, or not at all. */
    scroll?: boolean;
    /** Called every time it opens. The view may take the host as its root; it is disposed when the popover closes. */
    view: (host: HTMLElement) => IMountableView;
    /**
     * The user has closed it, or what it stood at is gone. For a page that keeps in its state whether it is open: `onClose` also comes when the page
     * itself has closed or disposed it.
     */
    onDismiss?: () => void;
}

/** The popover of the kit with a view in it that lives only while it is open. */
export class PopoverView extends Popover {
    public constructor({ name, type = "popover", pageId, scroll = true, view, onClose, onDismiss, ...props }: PopoverViewProps) {
        super({
            ...props,
            content: () => hostedView(view, scroll),
            onClose: (reason) => {
                onClose?.(reason);
                if (reason === "user" || reason === "anchor") onDismiss?.();
            },
        });
        nameElement(this, type, name);
        setData(this.root.dataset, "pageId", pageId);
    }

    /** For a page that keeps in its state whether it is open, with `onDismiss`. */
    public setOpen(open: boolean, at?: Anchor): void {
        if (open === this.isOpen) return;
        if (open) this.open(at);
        else this.close();
    }
}

function hostedView(createView: PopoverViewProps["view"], scroll: boolean): PopoverContent {
    const host = document.createElement("div");
    host.className = "popover-content";
    host.dataset.part = "content";
    host.toggleAttribute("data-scroll", scroll);
    const view = createView(host);
    if (view.root !== host) host.append(view.root);
    return { root: host, mount: () => view.mount(), dispose: () => view.dispose() };
}
