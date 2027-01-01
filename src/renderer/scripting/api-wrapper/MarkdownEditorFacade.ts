import { ElementEditorFacade } from "./ElementEditorFacade";
import type { IMarkdownEditor } from "../../api/types/markdown-editor";
import type { MarkdownEditor } from "../../editors/markdown";
import type { IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";

const MARKDOWN_ELEMENTS = [
    { name: "text-compare-left", purpose: "Compare with the left grouped page.", where: "left side of the Markdown text toolbar, when comparison is available" },
    { name: "markdown-expand-all", purpose: "Open all collapsible sections.", where: "right side of the Markdown toolbar, when the document has collapsible sections" },
    { name: "markdown-collapse-all", purpose: "Close all collapsible sections.", where: "right side of the Markdown toolbar, after Expand all, when the document has collapsible sections" },
    { name: "markdown-compact-toggle", purpose: "Toggle compact rendering.", where: "right side of the Markdown toolbar, before the editor switch" },
    { name: "find-input", purpose: "Find text.", where: "in the Markdown find bar, left side, when the find bar is open" },
    { name: "find-prev", purpose: "Previous match.", where: "in the Markdown find bar, after the find field, when the find bar is open" },
    { name: "find-next", purpose: "Next match.", where: "in the Markdown find bar, after Previous, when the find bar is open" },
    { name: "find-close", purpose: "Close the find bar.", where: "right edge of the Markdown find bar, when the find bar is open" },
] as const;

const MARKDOWN_EDITOR_MEMBERS: readonly IAiMember[] = [
    { name: "viewMounted", kind: "property", summary: "Whether the preview is mounted." },
    { name: "html", kind: "property", summary: "Rendered preview HTML; undefined when not mounted." },
    { name: "compactMode", kind: "property", summary: "Whether compact rendering is on." },
    { name: "searchVisible", kind: "property", summary: "Whether the find bar is open." },
    { name: "searchText", kind: "property", summary: "Current find text." },
    { name: "currentMatchIndex", kind: "property", summary: "Zero-based index of the current match." },
    { name: "totalMatches", kind: "property", summary: "Number of matches." },
    { name: "revealFragment", kind: "method", signature: "revealFragment(fragment)", summary: "Scroll to a heading fragment." },
    { name: "navigateBack", kind: "method", signature: "navigateBack()", summary: "Old alias of page.history.back(); prefer that." },
    { name: "toggleCompact", kind: "method", signature: "toggleCompact()", summary: "Toggle compact spacing and typography." },
    { name: "openSearch", kind: "method", signature: "openSearch()", summary: "Open the find bar." },
    { name: "closeSearch", kind: "method", signature: "closeSearch()", summary: "Close the find bar. It keeps its text." },
    { name: "setSearchText", kind: "method", signature: "setSearchText(text)", summary: "Set the find text." },
    { name: "nextMatch", kind: "method", signature: "nextMatch()", summary: "Go to the next match." },
    { name: "prevMatch", kind: "method", signature: "prevMatch()", summary: "Go to the previous match." },
];

const MARKDOWN_EDITOR_HELP = `The preview re-renders by itself when the page's content changes; there is no refresh action. To change what is shown, assign the page's content.
Right-clicking a rendered link opens its menu as menus[0].`;

/**
 * Safe facade around MarkdownEditor for script access.
 * Implements the IMarkdownEditor interface from api/types/markdown-editor.d.ts.
 *
 * - `html` reads from the DOM container (drawn by the kit's Markdown viewer)
 * - `viewMounted` indicates whether the container is available
 */
export class MarkdownEditorFacade extends ElementEditorFacade<MarkdownEditor> implements IAiVisible, IMarkdownEditor {
    constructor(private readonly editor: MarkdownEditor, readonly id: "md-view", readonly name: string) {
        super(id, name, MARKDOWN_ELEMENTS);
        this.setEditor(editor);
    }

    get aiVision(): IAiVisionDescriptor {
        return this.describeEditor({
            kind: "MarkdownEditor",
            summary: "Markdown preview: rendered HTML, compact mode and find.",
            members: MARKDOWN_EDITOR_MEMBERS,
            identitySummaries: { id: "Current editor id.", name: "Editor display name." },
            identityIndex: 0,
            help: MARKDOWN_EDITOR_HELP,
            summarize: () => ({
                kind: "MarkdownEditor", id: this.id, name: this.name,
                viewMounted: this.viewMounted,
                compactMode: this.compactMode,
                searchVisible: this.searchVisible,
                currentMatchIndex: this.currentMatchIndex,
                totalMatches: this.totalMatches,
            }),
        });
    }

    get viewMounted(): boolean {
        return this.editor.viewMounted;
    }

    get html(): string | undefined {
        return this.editor.containerInnerHtml;
    }

    get compactMode(): boolean {
        return this.editor.state.get().compactMode;
    }

    get searchVisible(): boolean {
        return this.editor.search?.isOpen ?? false;
    }

    get searchText(): string {
        return this.editor.search?.text ?? "";
    }

    get currentMatchIndex(): number {
        return Math.max(0, this.editor.search?.place ?? 0);
    }

    get totalMatches(): number {
        return this.editor.search?.count ?? 0;
    }

    revealFragment(fragment: string): void {
        this.editor.revealFragment(fragment);
    }

    async navigateBack(): Promise<void> {
        await this.editor.page?.history?.back();
    }

    toggleCompact(): void {
        this.editor.toggleCompact();
    }

    openSearch(): void {
        this.editor.openSearch();
    }

    closeSearch(): void {
        this.editor.closeSearch();
    }

    setSearchText(text: string): void {
        this.editor.setSearchText(text);
    }

    nextMatch(): void {
        this.editor.nextMatch();
    }

    prevMatch(): void {
        this.editor.prevMatch();
    }
}
