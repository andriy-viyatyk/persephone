import { pages } from "../../api/pages";
import {
    applyPanelAttributes,
    createPanelElement,
    resolvePanelAttributes,
    type PanelStyleProps,
} from "../../uikit/Panel/panel-style";
import { MinimapView } from "../../uikit/Minimap/MinimapView";
import type { MinimapProps } from "../../uikit/Minimap/MinimapView";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import type { Cleanup } from "../../../shared/disposable-store";
import { isShortcutKey, letterShortcuts } from "../../../shared/shortcut-keys";
import { FindBarView, type FindBarProps } from "../shared/FindBarView";
import { MarkdownBlockView, type MarkdownBlockProps } from "./MarkdownBlockView";
import type {
    MarkdownBodyHostState,
    MarkdownBodyModel,
    MarkdownBodyState,
    MarkdownQueueEvent,
} from "./MarkdownBodyModel";
import { pageSourceSession, type SourceSession } from "../../api/pages/page-source-session";
import { isGuideHref, isLocalMarkdownHref } from "./markdown-nav";
import { markdownOriginForPath, type MarkdownOrigin } from "./markdown-sanitize";

export interface MarkdownBodyViewProps {
    model: MarkdownBodyModel;
}

function queueFor(model: MarkdownBodyModel): NonNullable<MarkdownBodyModel["queue"]> {
    const queue = model.queue ?? model.typedQueue;
    if (!queue) throw new Error("Markdown body model must provide a command queue");
    return queue;
}

interface MarkdownProjection {
    compactMode: MarkdownBodyState["compactMode"];
    searchVisible: MarkdownBodyState["searchVisible"];
    searchText: MarkdownBodyState["searchText"];
    currentMatchIndex: MarkdownBodyState["currentMatchIndex"];
    totalMatches: MarkdownBodyState["totalMatches"];
}

type HostProjection = Pick<MarkdownBodyHostState, "content" | "filePath" | "title">;

const EMPTY_HOST: HostProjection = { content: "", filePath: undefined, title: "" };

function selectProjection(state: MarkdownBodyState): MarkdownProjection {
    return {
        compactMode: state.compactMode,
        searchVisible: state.searchVisible,
        searchText: state.searchText,
        currentMatchIndex: state.currentMatchIndex,
        totalMatches: state.totalMatches,
    };
}

function selectHostProjection(state: MarkdownBodyHostState): HostProjection {
    return { content: state.content, filePath: state.filePath, title: state.title };
}

function rootPanelProps(): PanelStyleProps {
    return {
        name: "markdown-view-root",
        direction: "row",
        flex: 1,
        height: 0,
        overflow: "hidden",
    };
}

function findColumnProps(): PanelStyleProps {
    return {
        name: "markdown-find-column",
        direction: "column",
        flex: 1,
        width: 0,
    };
}

function scrollPanelProps(
    compact: boolean,
): PanelStyleProps {
    return {
        name: "markdown-scroll",
        direction: "column",
        flex: 1,
        height: 0,
        overflowY: "auto",
        overflowX: "hidden",
        scrollbar: "hidden",
        paddingX: compact ? "md" : "xxl",
    };
}

/** A page without a path holds text the user, a script or an agent put there, so it is local. */
function bodyOrigin(filePath: string | undefined, source: SourceSession | undefined): MarkdownOrigin {
    // Content of a session-only or routed page came out of a browser page.
    if (source?.route) return "routed";
    if (source?.privacy) return "untrusted";
    return filePath ? markdownOriginForPath(filePath) : "local";
}

function sameBlockProps(a: MarkdownBlockProps | undefined, b: MarkdownBlockProps): boolean {
    return !!a
        && a.commandQueue === b.commandQueue
        && a.content === b.content
        && a.highlightText === b.highlightText
        && a.compact === b.compact
        && a.filePath === b.filePath
        && a.origin === b.origin
        && a.sourceSession?.privacy === b.sourceSession?.privacy
        && a.sourceSession?.route === b.sourceSession?.route
        && a.onMatchCountChange === b.onMatchCountChange
        && a.onDetailsCountChange === b.onDetailsCountChange;
}

export class MarkdownBodyView extends VanillaView<MarkdownBodyViewProps> {
    private model: MarkdownBodyModel;
    private findColumn!: HTMLDivElement;
    private scrollPanel!: HTMLDivElement;
    private markdownBlock!: MarkdownBlockView;
    private findBar: FindBarView | undefined;
    private minimap: MinimapView | undefined;

    private modelSubscription: (() => void) | undefined;
    private hostSubscription: (() => void) | undefined;
    private detachViewPort: (() => void) | undefined;
    private queueSubscription: (() => void) | undefined;
    private pageFocusSubscription: (() => void) | undefined;
    private boundModel: MarkdownBodyModel | undefined;
    private boundHost: MarkdownBodyModel["host"] = null;

    private hostProjection: HostProjection;
    private lastProjection: MarkdownProjection | undefined;
    private lastBlockProps: MarkdownBlockProps | undefined;
    private appliedCompact: boolean | undefined;
    private scrollTop = 0;
    private anchorRetry: Cleanup | null = null;
    private lifecycleGeneration = 0;
    private active = true;

    private readonly cancelAnchorRetry = (): void => {
        this.anchorRetry?.();
        this.anchorRetry = null;
    };

    private readonly handleQueueEvent = (event: MarkdownQueueEvent): void => {
        if (!this.active) return;
        if (event.type === "focus") {
            this.scrollPanel.focus();
        } else {
            this.scrollToAnchor(event.fragment);
        }
    };

    private readonly onScroll = (): void => {
        this.scrollTop = this.scrollPanel.scrollTop;
    };

    private readonly onKeyDown = (event: KeyboardEvent): void => {
        if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey
            && isShortcutKey(event, letterShortcuts.find)) {
            event.preventDefault();
            this.model.openSearch();
        } else if (event.key === "Escape" && this.model.state.get().searchVisible) {
            event.preventDefault();
            this.model.closeSearch();
        } else if (event.key === "F3" && event.shiftKey) {
            event.preventDefault();
            this.model.prevMatch();
        } else if (event.key === "F3") {
            event.preventDefault();
            this.model.nextMatch();
        }
    };

    private readonly onLinkClickCapture = (event: MouseEvent): void => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
            || event.button !== 0) return;
        if (!(event.target instanceof Element)) return;

        const anchor = event.target.closest("a");
        if (!anchor) return;
        const href = anchor.getAttribute("href") || "";
        if (href.startsWith("#")) {
            event.preventDefault();
            event.stopPropagation();
            let fragment = href.slice(1);
            try {
                fragment = decodeURIComponent(fragment);
            } catch {
                // Keep the raw fragment when it is not valid URI encoding.
            }
            this.scrollToAnchor(fragment);
            return;
        }
        if (!isLocalMarkdownHref(href) && !isGuideHref(href)) return;

        if (this.model.followLink(href)) {
            event.preventDefault();
            event.stopPropagation();
        }
    };

    private readonly onMatchCountChange = (count: number): void => {
        if (!this.active) return;
        if (count !== this.model.state.get().totalMatches) this.model.setMatchCount(count);
    };

    private readonly onDetailsCountChange = (count: number): void => {
        if (!this.active) return;
        this.model.setDetailsCount?.(count);
    };

    public constructor(props: MarkdownBodyViewProps) {
        const root = createPanelElement(rootPanelProps());

        super(props, root);
        this.model = props.model;
        this.hostProjection = props.model.host
            ? selectHostProjection(props.model.host.state.get())
            : EMPTY_HOST;
    }

    protected onMount(): void {
        this.model = this.props.model;
        const compact = this.model.state.get().compactMode;
        this.findColumn = createPanelElement(findColumnProps());
        this.scrollPanel = createPanelElement(
            scrollPanelProps(compact),
        );
        this.hostProjection = this.model.host
            ? selectHostProjection(this.model.host.state.get())
            : EMPTY_HOST;
        this.markdownBlock = this.child(new MarkdownBlockView({
            commandQueue: queueFor(this.model),
            content: this.hostProjection.content,
            highlightText: this.getHighlightText(),
            compact,
            filePath: this.hostProjection.filePath,
            origin: bodyOrigin(this.hostProjection.filePath, pageSourceSession(this.model.page)),
            sourceSession: pageSourceSession(this.model.page),
            onMatchCountChange: this.onMatchCountChange,
            onDetailsCountChange: this.onDetailsCountChange,
        }));
        this.scrollPanel.append(this.markdownBlock.root);
        this.findColumn.append(this.scrollPanel);
        this.root.append(this.findColumn);
        this.root.tabIndex = -1;
        this.appliedCompact = undefined;
        this.markdownBlock.mount();
        this.lastBlockProps = this.blockProps();
        this.reconcileMinimap();
        this.attachModelViewPort();
        this.own(() => this.detachViewPort?.());
        this.bindToHostIfNeeded();
        this.bindModel();
        this.bindPageFocus();

        this.listen(this.root, "keydown", this.onKeyDown);
        this.listen(this.scrollPanel, "scroll", this.onScroll);
        this.listen(this.scrollPanel, "click", this.onLinkClickCapture, { capture: true });

        // ComponentQueue.subscribe drains pending focus/anchor events synchronously.
        // The block request handler must therefore already be mounted.
        this.subscribeToQueue();
    }

    protected onUpdate(props: MarkdownBodyViewProps): void {
        if (this.model !== props.model) {
            this.replaceModel(props.model);
            return;
        }

        this.reconcileMinimap();
        this.bindToHostIfNeeded();
        this.applyProjection(selectProjection(this.model.state.get()));
    }

    protected onDispose(): void {
        this.active = false;
        this.lifecycleGeneration += 1;
        this.cancelAnchorRetry();
        this.queueSubscription?.();
        this.queueSubscription = undefined;
        this.modelSubscription?.();
        this.modelSubscription = undefined;
        this.hostSubscription?.();
        this.hostSubscription = undefined;
        this.pageFocusSubscription?.();
        this.pageFocusSubscription = undefined;
        this.detachViewPort?.();
    }

    private replaceModel(nextModel: MarkdownBodyModel): void {
        this.cancelAnchorRetry();
        this.lifecycleGeneration += 1;
        this.queueSubscription?.();
        this.queueSubscription = undefined;
        this.modelSubscription?.();
        this.modelSubscription = undefined;
        this.hostSubscription?.();
        this.hostSubscription = undefined;
        this.pageFocusSubscription?.();
        this.pageFocusSubscription = undefined;
        this.detachViewPort?.();

        this.model = nextModel;
        this.boundModel = undefined;
        this.boundHost = null;
        this.hostProjection = nextModel.host
            ? selectHostProjection(nextModel.host.state.get())
            : EMPTY_HOST;
        this.lastProjection = undefined;
        this.lastBlockProps = undefined;
        this.attachModelViewPort();
        this.reconcileMinimap();
        this.bindToHostIfNeeded();
        this.bindModel();
        this.bindPageFocus();
        this.subscribeToQueue();
    }

    private attachModelViewPort(): void {
        this.detachViewPort = this.model.attachViewPort?.({
            renderedHtml: () => this.scrollPanel.innerHTML,
        });
    }

    private bindModel(): void {
        const model = this.model;
        const generation = this.lifecycleGeneration;
        this.lastProjection = undefined;
        this.applyProjection(selectProjection(model.state.get()));
        this.modelSubscription = this.ownSubscription(model.state.subscribe(
            (projection) => {
                if (!this.isCurrent(model, generation)) return;
                this.applyProjection(projection);
            },
            selectProjection,
        ));
    }

    private bindToHostIfNeeded(): void {
        const host = this.model.host;
        if (this.boundModel === this.model && this.boundHost === host) return;

        this.hostSubscription?.();
        this.hostSubscription = undefined;
        this.boundModel = this.model;
        this.boundHost = host;
        this.hostProjection = host ? selectHostProjection(host.state.get()) : EMPTY_HOST;
        this.updateMarkdownBlock();
        if (!host) return;

        const model = this.model;
        const generation = this.lifecycleGeneration;
        this.hostSubscription = this.ownSubscription(host.state.subscribe(
            (projection) => {
                if (!this.isCurrent(model, generation)) return;
                this.hostProjection = projection;
                this.updateMarkdownBlock();
            },
            selectHostProjection,
        ));
    }

    private bindPageFocus(): void {
        const model = this.model;
        if (!model.page) return;
        const generation = this.lifecycleGeneration;
        this.pageFocusSubscription = this.ownSubscription(pages.onFocus.subscribe((page) => {
            if (!this.isCurrent(model, generation) || page !== model.page) return;
            Promise.resolve().then(() => {
                if (!this.isCurrent(model, generation)) return;
                this.scrollPanel.scrollTop = this.scrollTop;
            });
        }));
    }

    private subscribeToQueue(): void {
        this.queueSubscription = this.ownSubscription(queueFor(this.model).subscribe(this.handleQueueEvent));
    }

    private applyProjection(projection: MarkdownProjection): void {
        if (!this.active) return;
        const previous = this.lastProjection;
        this.lastProjection = projection;
        this.reconcileMinimap();
        this.reconcileSearchBar(projection);
        this.updateMarkdownBlock();

        // A new render keeps the mark by itself; the view scrolls only when the search moved. The count of a new
        // search text is not known yet here, and the request does nothing without a match.
        const searchChanged = !!previous && previous.searchText !== projection.searchText;
        const matchMoved = !previous
            || previous.currentMatchIndex !== projection.currentMatchIndex
            || previous.totalMatches === 0;
        if (searchChanged || (matchMoved && projection.totalMatches > 0)) {
            void queueFor(this.model).execute({
                type: "scrollToMatch",
                index: projection.currentMatchIndex,
            });
        }
    }

    private reconcileSearchBar(projection: MarkdownProjection): void {
        const visible = projection.searchVisible;
        if (!visible) {
            if (this.findBar) {
                this.releaseChild(this.findBar);
                this.findBar = undefined;
            }
            return;
        }

        const props = this.findBarProps(projection);
        if (!this.findBar) {
            const findBar = this.child(new FindBarView(props));
            this.findColumn.insertBefore(findBar.root, this.scrollPanel);
            this.findBar = findBar;
            findBar.mount();
        } else {
            this.findBar.update(props);
        }
    }

    private reconcileMinimap(): void {
        const compact = this.model.state.get().compactMode;
        if (this.appliedCompact !== compact) {
            applyPanelAttributes(this.scrollPanel, resolvePanelAttributes(scrollPanelProps(compact)));
            this.appliedCompact = compact;
        }

        if (!this.minimap) {
            const minimapProps: MinimapProps = {
                name: "markdown-minimap",
                scrollContainer: this.scrollPanel,
            };
            const minimap = this.child(new MinimapView(minimapProps));
            this.root.append(minimap.root);
            this.minimap = minimap;
            minimap.mount();
        }
    }

    private findBarProps(projection: MarkdownProjection): FindBarProps {
        return {
            text: projection.searchText,
            currentMatch: projection.currentMatchIndex,
            totalMatches: projection.totalMatches,
            onTextChange: this.model.setSearchText,
            onNext: this.model.nextMatch,
            onPrev: this.model.prevMatch,
            onClose: this.model.closeSearch,
        };
    }

    private getHighlightText(): string {
        const state = this.model.state.get();
        return state.searchVisible && state.searchText ? state.searchText : "";
    }

    private blockProps(): MarkdownBlockProps {
        const state = this.model.state.get();
        return {
            commandQueue: queueFor(this.model),
            content: this.hostProjection.content,
            highlightText: this.getHighlightText(),
            compact: state.compactMode,
            filePath: this.hostProjection.filePath,
            origin: bodyOrigin(this.hostProjection.filePath, pageSourceSession(this.model.page)),
            sourceSession: pageSourceSession(this.model.page),
            onMatchCountChange: this.onMatchCountChange,
            onDetailsCountChange: this.onDetailsCountChange,
        };
    }

    private updateMarkdownBlock(): void {
        const nextProps = this.blockProps();
        if (sameBlockProps(this.lastBlockProps, nextProps)) return;

        const previousScrollTop = this.scrollPanel.scrollTop;
        this.lastBlockProps = nextProps;
        this.markdownBlock.update(nextProps);
        if (this.scrollPanel.scrollTop !== previousScrollTop) {
            this.scrollPanel.scrollTop = previousScrollTop;
        }
    }

    private scrollToAnchor(fragment: string): void {
        this.cancelAnchorRetry();
        const model = this.model;
        const generation = this.lifecycleGeneration;
        let attempts = 0;

        const attempt = (): void => {
            this.anchorRetry = null;
            if (!this.isCurrent(model, generation)) return;
            if (queueFor(model).pendingRequestCount > 0) return;

            void queueFor(model).execute({ type: "scrollToAnchor", fragment }).then(
                (found) => {
                    if (!this.isCurrent(model, generation)) return;
                    if (found) {
                        this.scrollTop = this.scrollPanel.scrollTop;
                        return;
                    }
                    if (++attempts <= 10 && this.isCurrent(model, generation)) {
                        // A frame yield, NOT a layout probe. The anchor is missing because content
                        // is still rendering, not because this container lacks layout — and
                        // `markdownBlock.root` is already laid out by now, so `firstLayout` fires
                        // immediately and burns all ten attempts in a handful of microtasks without
                        // ever letting the renderer paint. deliberately leaves this on
                        // `schedule.raf`; a real fix needs a render-complete signal from the queue.
                        this.anchorRetry = this.schedule.raf(attempt);
                    }
                },
                () => {
                    // A replaced or disposed queue can reject its pending request.
                },
            );
        };

        attempt();
    }

    private isCurrent(model: MarkdownBodyModel, generation: number): boolean {
        return this.active && this.model === model && this.lifecycleGeneration === generation;
    }
}
