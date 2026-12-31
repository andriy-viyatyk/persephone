import { pages } from "../../api/pages";
import { pageSourceSession, type SourceSession } from "../../api/pages/page-source-session";
import { FindBar, Minimap } from "../../controls/kit-advanced";
import { applyPanelAttributes, createPanelElement, resolvePanelAttributes, type PanelStyleProps } from "../../controls/panel-style";
import { nameElement } from "../../view/name-element";
import { VanillaView } from "../../view/vanilla-view";
import type { MarkdownBodyHostState, MarkdownBodyModel, MarkdownQueueEvent } from "./MarkdownBodyModel";
import { MarkdownView, type MarkdownSource } from "./MarkdownView";
import { markdownOriginForPath, type MarkdownOrigin } from "./markdown-links";
import { isGuideHref, isLocalMarkdownHref } from "./markdown-nav";

export interface MarkdownBodyViewProps {
    model: MarkdownBodyModel;
}

/** How many frames a heading may take to come: the text of the page may still be loading. */
const ANCHOR_FRAMES = 10;

const FIND_BAR_PARTS = {
    "find-input": ".pk-input",
    "find-prev": ".pk-find-bar-previous",
    "find-next": ".pk-find-bar-next",
    "find-close": ".pk-find-bar-close",
    "find-match-counter": ".pk-find-bar-count",
};

/** Names are for agents and tests, who mean the document and not its small copy. */
const NOT_IN_MINIMAP = ["data-name"];

function scrollPanelProps(compact: boolean): PanelStyleProps {
    return {
        name: "markdown-scroll",
        direction: "column",
        flex: 1,
        overflowY: "auto",
        overflowX: "hidden",
        scrollbar: "hidden", // the minimap shows where one is
        paddingX: compact ? "xl" : "xxl",
        paddingY: compact ? "md" : "xl",
    };
}

/** A page without a path holds text the user, a script or an agent put there, so it is local. */
function bodyOrigin(filePath: string | undefined, source: SourceSession | undefined): MarkdownOrigin {
    // Content of a session-only or routed page came out of a browser page.
    if (source?.route) return "routed";
    if (source?.privacy) return "untrusted";
    return filePath ? markdownOriginForPath(filePath) : "local";
}

/** A Markdown document with a minimap and a find bar. */
export class MarkdownBodyView extends VanillaView<MarkdownBodyViewProps> {
    private readonly model: MarkdownBodyModel;
    private readonly scrollPanel = createPanelElement(scrollPanelProps(false));
    private readonly markdown: MarkdownView;
    private readonly findBar: FindBar;
    private scrollTop = 0;

    public constructor(props: MarkdownBodyViewProps) {
        super(props, createPanelElement({ name: "markdown-view-root", direction: "row", flex: 1, height: 0, overflow: "hidden" }));
        this.model = props.model;
        this.root.tabIndex = -1;
        this.scrollPanel.tabIndex = -1;
        this.markdown = this.child(new MarkdownView(this.source()));
        this.findBar = nameElement(this.child(new FindBar({ target: this.scrollPanel, shortcuts: this.root })), "find-bar", "find-bar");
    }

    protected onMount(): void {
        const minimap = nameElement(this.child(new Minimap({ target: this.scrollPanel, leaveOut: NOT_IN_MINIMAP })), "minimap", "markdown-minimap");
        this.root.append(this.scrollPanel, minimap.root, this.findBar.root);
        this.scrollPanel.append(this.markdown.mount());
        minimap.mount();
        this.findBar.mount();
        for (const [name, selector] of Object.entries(FIND_BAR_PARTS)) {
            const part = this.findBar.root.querySelector<HTMLElement>(selector);
            if (part) part.dataset.name = name;
        }

        const { model, findBar, markdown, scrollPanel } = this;
        const detach = model.attachViewPort?.({ renderedHtml: () => scrollPanel.innerHTML, search: findBar });
        if (detach) this.own(detach);
        this.ownSubscription(model.state.subscribe(() => this.showSource(), (state) => state.compactMode));
        if (model.host) {
            this.ownSubscription(model.host.state.subscribe(() => this.showSource(), ({ content, filePath }): Partial<MarkdownBodyHostState> => ({ content, filePath })));
        }

        this.listen(scrollPanel, "scroll", () => { this.scrollTop = scrollPanel.scrollTop; });
        // In the bar itself the kit closes it.
        this.listen(this.root, "keydown", (event) => {
            if (event.key !== "Escape" || !findBar.isOpen) return;
            event.preventDefault();
            findBar.close();
        });
        // A page that wasn't shown has lost its place.
        this.ownSubscription(pages.onFocus.subscribe((page) => {
            if (!model.page || page !== model.page) return;
            queueMicrotask(() => { if (!this.isDisposed) scrollPanel.scrollTop = this.scrollTop; });
        }));
        model.setDetailsCount?.(markdown.detailsCount);
        // Waiting events come at once, so everything is there by now.
        this.ownSubscription(model.queue.subscribe(this.onQueueEvent));
    }

    private source(): MarkdownSource {
        const { host, page, state } = this.model;
        const { content: text = "", filePath } = host?.state.get() ?? {};
        const sourceSession = pageSourceSession(page);
        return {
            text,
            filePath,
            compact: state.get().compactMode,
            origin: bodyOrigin(filePath, sourceSession),
            sourceSession,
            onLink: this.followLink,
        };
    }

    private showSource(): void {
        const source = this.source();
        applyPanelAttributes(this.scrollPanel, resolvePanelAttributes(scrollPanelProps(source.compact ?? false)));
        this.markdown.show(source);
        this.model.setDetailsCount?.(this.markdown.detailsCount);
    }

    /** Documents and guides open in this page; with a key or the middle button in a new one, as all other links. */
    private readonly followLink = (href: string, event: MouseEvent): boolean => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return false;
        return (isLocalMarkdownHref(href) || isGuideHref(href)) && this.model.followLink(href);
    };

    private readonly onQueueEvent = (event: MarkdownQueueEvent): void => {
        const { findBar, markdown } = this;
        switch (event.type) {
            case "focus": return this.scrollPanel.focus({ preventScroll: true });
            case "anchor": return this.scrollToAnchor(event.fragment, ANCHOR_FRAMES);
            case "setDetailsOpen": return markdown.setDetailsOpen(event.open);
            case "openSearch": return findBar.open();
            case "closeSearch": return findBar.close();
            case "find": return findBar.find(event.text);
            case "nextMatch": return findBar.next();
            case "prevMatch": return findBar.previous();
        }
    };

    private scrollToAnchor(fragment: string, frames: number): void {
        if (this.markdown.scrollToAnchor(fragment)) {
            // At once, because the event comes later than the page's focus, which goes back to this place.
            this.scrollTop = this.scrollPanel.scrollTop;
        } else if (frames > 0) {
            this.schedule.raf(() => this.scrollToAnchor(fragment, frames - 1));
        }
    }
}
