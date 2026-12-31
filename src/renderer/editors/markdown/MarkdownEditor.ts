import { EditorId } from "../../../shared/editor-ids";
import { app } from "../../api/app";
import { createLinkData } from "../../../shared/link-data";
import { pageSourceSession } from "../../api/pages/page-source-session";
import { TComponentState } from "../../core/state/state";
import type { EditorStateBase } from "../base/EditorModel";
import { TextHostEditorModel } from "../base/TextHostEditorModel";
import { TextFileModel } from "../content-host/TextFileModel";
import { FRAGMENT_NAV_TRAIT } from "../base/editor-traits";
import { ViewPort } from "../base/view-port";
import type {
    MarkdownBodyState,
    MarkdownBodyViewPort,
    MarkdownQueueEvent,
    MarkdownSearch,
} from "./MarkdownBodyModel";

export type { MarkdownQueueEvent } from "./MarkdownBodyModel";

/**
 * HS1 host-slot shape — `compactMode` rides `host.editorSettings["md-view"]`
 * so it survives Markdown↔Monaco switches AND app restarts (PV2/PV6 HS1
 * amendment 2026-05-21).
 */
interface MarkdownViewSettings {
    compactMode?: boolean;
}

export interface MarkdownEditorState extends EditorStateBase, MarkdownBodyState {
    // HS1 — rides host.editorSettings["md-view"]. Bounded boolean.
    compactMode: boolean;
    // View-derived — collapsible <details> sections in the rendered document;
    // the toolbar shows Expand/Collapse All only when there are any.
    detailsCount: number;
}

export const defaultMarkdownEditorState: MarkdownEditorState = {
    id: "",
    title: "",
    modified: false,
    secondaryView: undefined,
    compactMode: false,
    detailsCount: 0,
};

export class MarkdownEditor extends TextHostEditorModel<
    MarkdownEditorState,
    MarkdownQueueEvent
> {
    readonly editorId = EditorId.mdView;
    protected readonly displayName = "Markdown";

    private readonly viewPort = new ViewPort<MarkdownBodyViewPort>();

    constructor(state: TComponentState<MarkdownEditorState>) {
        super(state);
        this.traits.add(FRAGMENT_NAV_TRAIT, {
            revealFragment: (fragment) => this.revealFragment(fragment),
        });
    }

    focus(): void {
        this.queue.send({ type: "focus" });
    }

    /** — scroll to a heading anchor from a `#fragment` link. The body may
     *  not be mounted yet (this runs right after the editor is attached to the
     *  page); `ComponentQueue` buffers the event and drains it on subscribe. */
    revealFragment(fragment: string): void {
        if (fragment) this.queue.send({ type: "anchor", fragment });
    }

    followLink(href: string): boolean {
        const page = this.page;
        const pageId = page?.id;
        if (!page || !pageId) return false;

        void app.events.openRawLink.sendAsync(
            createLinkData(href, {
                pageId, target: EditorId.mdView, sourceId: "markdown-link", sourceSession: pageSourceSession(page),
            }),
        );
        return true;
    }

    adoptHost(host: TextFileModel): void {
        super.adoptHost(host);

        // The body subscribes to host.state itself; no editor-side content event is needed.

        // HS1 — seed `compactMode` from host slot (sync, no flicker) and mirror changes back.
        this.mirrorHostSettings<MarkdownViewSettings>(
            (saved) => {
                if (saved.compactMode !== undefined) {
                    this.state.update((s) => {
                        s.compactMode = saved.compactMode;
                    });
                }
            },
            (s) => ({ compactMode: s.compactMode }),
            (s) => s.compactMode,
        );
    }

    // ── View-driven setters / state mutators ────────────────────────────

    attachViewPort(port: MarkdownBodyViewPort): () => void {
        return this.viewPort.attach(port);
    }

    toggleCompact = (): void => {
        this.state.update((s) => {
            s.compactMode = !s.compactMode;
        });
    };

    openSearch = (): void => this.queue.send({ type: "openSearch" });

    closeSearch = (): void => this.queue.send({ type: "closeSearch" });

    /** The text is found when the find bar is open. */
    setSearchText = (text: string): void => this.queue.send({ type: "find", text });

    nextMatch = (): void => this.queue.send({ type: "nextMatch" });

    prevMatch = (): void => this.queue.send({ type: "prevMatch" });

    setDetailsCount = (count: number): void => {
        this.state.update((s) => {
            s.detailsCount = count;
        });
    };

    expandAllDetails = (): void => {
        this.queue.send({ type: "setDetailsOpen", open: true });
    };

    collapseAllDetails = (): void => {
        this.queue.send({ type: "setDetailsOpen", open: false });
    };

    // ── Facade-only accessors ─────────────────────────────────────

    get containerInnerHtml(): string | undefined {
        return this.viewPort.get()?.renderedHtml();
    }

    /** What the find bar says, while the view is mounted. */
    get search(): MarkdownSearch | undefined {
        return this.viewPort.get()?.search;
    }

    get viewMounted(): boolean {
        return this.viewPort.get() !== undefined;
    }

    async dispose(): Promise<void> {
        this.viewPort.clear();
        await super.dispose();
    }
}
