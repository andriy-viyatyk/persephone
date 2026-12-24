import { EditorFacadeBase } from "./EditorFacadeBase";
import type { IMnemeRootEditor, IMnemeSearchHit, MnemeSearchMode } from "../../api/types/mneme-root-editor";
import type { IAiElementDeclaration, IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import type { MnemeRootEditorModel } from "../../editors/mneme-root/MnemeRootEditorModel";
import type { WikiSearchHit } from "../../api/mneme/mneme-types";

const MNEME_ROOT_ELEMENTS: readonly IAiElementDeclaration[] = [
    { name: "mneme-search-input", purpose: "Search query.", where: "search toolbar, left" },
    { name: "mneme-search-mode", purpose: "Search mode selector.", where: "search toolbar, after the query" },
    { name: "mneme-filters-toggle", purpose: "Show filters.", where: "search toolbar, after the mode" },
    { name: "mneme-search-run", purpose: "Run search.", where: "search toolbar, right" },
    { name: "mneme-filter-tags", purpose: "Included tags.", where: "Filters panel, first row" },
    { name: "mneme-filter-exclude-tags", purpose: "Excluded tags.", where: "Filters panel, second row" },
    { name: "mneme-filter-date-from", purpose: "Date from.", where: "Filters panel, date range left" },
    { name: "mneme-filter-date-to", purpose: "Date to.", where: "Filters panel, date range right" },
    { name: "mneme-filters-clear", purpose: "Clear filters.", where: "Filters panel, bottom right" },
];

const MNEME_ROOT_MEMBERS: readonly IAiMember[] = [
    { name: "rootFolder", kind: "property", summary: "Root folder, or undefined." },
    { name: "rootName", kind: "property", summary: "Mneme root name; undefined until resolved." },
    { name: "resolving", kind: "property", summary: "Whether the root is being resolved." },
    { name: "rootState", kind: "property", summary: "ready, opening, noIndex or unavailable." },
    { name: "error", kind: "property", summary: "Root-resolution error or why the root is not ready, or undefined." },
    { name: "query", kind: "property", summary: "Search query." },
    { name: "mode", kind: "property", summary: "Search mode: \"text\" | \"vector\" | \"hybrid\"." },
    { name: "filterTags", kind: "property", summary: "Included tags." },
    { name: "filterExcludeTags", kind: "property", summary: "Excluded tags." },
    { name: "dateFrom", kind: "property", summary: "Inclusive lower date bound, or undefined." },
    { name: "dateTo", kind: "property", summary: "Inclusive upper date bound, or undefined." },
    { name: "tagVocab", kind: "property", summary: "Tags of the root; undefined until loaded." },
    { name: "selectedDocumentHref", kind: "property", summary: "Selected document href, or undefined." },
    { name: "hasSearched", kind: "property", summary: "Whether a search has completed." },
    { name: "searching", kind: "property", summary: "Whether a search is running." },
    { name: "results", kind: "property", summary: "{ uri, title, tags, snippet, score }[]; undefined before a search, [] on no hits or failure." },
    { name: "searchNote", kind: "property", summary: "Note when the search mode degraded, or undefined." },
    { name: "searchError", kind: "property", summary: "Search error, or undefined." },
    { name: "setQuery", kind: "method", signature: "setQuery(query)", summary: "Set the query; does not search." },
    { name: "setMode", kind: "method", signature: "setMode(mode: \"text\" | \"vector\" | \"hybrid\")", summary: "Set the mode; does not search." },
    { name: "setFilterTags", kind: "method", signature: "setFilterTags(tags: string[])", summary: "Set included tags." },
    { name: "setExcludeTags", kind: "method", signature: "setExcludeTags(tags: string[])", summary: "Set excluded tags." },
    { name: "setDateFrom", kind: "method", signature: "setDateFrom(date)", summary: "Set the lower date bound; \"\" clears it." },
    { name: "setDateTo", kind: "method", signature: "setDateTo(date)", summary: "Set the upper date bound; \"\" clears it." },
    { name: "clearFilters", kind: "method", signature: "clearFilters()", summary: "Clear tag and date filters." },
    { name: "runSearch", kind: "method", signature: "runSearch()", summary: "Search with the current query and filters." },
];

// Kept: agents expected this page to survive opening a document (feedback log, EPIC-188 / US-2075).
const MNEME_ROOT_HELP = `Documents are listed and opened in page.panels["mneme-tree"]; opening one replaces this page with a Markdown page,
so read results first. Document contents and edits go through the Mneme MCP server.`;

export class MnemeRootEditorFacade extends EditorFacadeBase<MnemeRootEditorModel> implements IAiVisible, IMnemeRootEditor {
    constructor(
        private readonly editor: MnemeRootEditorModel,
        readonly id: "mneme-root",
        readonly name: string,
    ) {
        super(id, name);
        this.setEditor(editor);
    }

    get aiVision(): IAiVisionDescriptor {
        return this.describeEditor({
            kind: "MnemeRootEditor",
            summary: "Mneme root: search one knowledge-base root by text, vector or hybrid.",
            members: MNEME_ROOT_MEMBERS,
            identitySummaries: { id: "Editor id: mneme-root.", name: "Editor display name." },
            identityIndex: 0,
            help: MNEME_ROOT_HELP,
            elements: MNEME_ROOT_ELEMENTS,
            highlightOptions: { all: true },
            summarize: () => ({
                kind: "MnemeRootEditor",
                id: this.id,
                name: this.name,
                ...(this.rootFolder !== undefined ? { rootFolder: this.rootFolder } : {}),
                ...(this.rootName !== undefined ? { rootName: this.rootName } : {}),
                resolving: this.resolving,
                rootState: this.rootState,
                query: this.query,
                mode: this.mode,
                hasSearched: this.hasSearched,
                searching: this.searching,
                ...(this.error !== undefined ? { error: this.error } : {}),
            }),
        });
    }

    get rootFolder(): string | undefined { return this.editor.state.get().rootFolder || undefined; }

    get rootName(): string | undefined { return this.editor.state.get().rootName || undefined; }

    get resolving(): boolean { return this.editor.state.get().resolving; }

    get rootState() { return this.editor.state.get().rootState; }
    get error(): string | undefined {
        const state = this.editor.state.get();
        return state.error || state.rootReason || undefined;
    }

    get query(): string { return this.editor.state.get().searchQuery; }

    get mode(): MnemeSearchMode { return this.editor.state.get().searchMode; }

    get filterTags(): readonly string[] { return [...this.editor.state.get().filterTags]; }

    get filterExcludeTags(): readonly string[] { return [...this.editor.state.get().filterExcludeTags]; }

    get dateFrom(): string | undefined { return this.editor.state.get().dateFrom || undefined; }

    get dateTo(): string | undefined { return this.editor.state.get().dateTo || undefined; }

    get tagVocab(): readonly string[] | undefined {
        const state = this.editor.state.get();
        return state.tagVocabLoaded ? [...state.tagVocab] : undefined;
    }

    get selectedDocumentHref(): string | undefined { return this.editor.state.get().selectedHref || undefined; }

    get hasSearched(): boolean { return this.editor.state.get().hasSearched; }

    get searching(): boolean { return this.editor.state.get().searching; }

    get results(): readonly IMnemeSearchHit[] | undefined {
        const state = this.editor.state.get();
        return state.hasSearched ? state.results.map(copySearchHit) : undefined;
    }

    get searchNote(): string | undefined { return this.editor.state.get().searchNote || undefined; }

    get searchError(): string | undefined { return this.editor.state.get().searchError || undefined; }

    setQuery(query: string): void { this.editor.setQuery(query); }

    setMode(mode: MnemeSearchMode): void { this.editor.setMode(mode); }

    setFilterTags(tags: string[]): void { this.editor.setFilterTags([...tags]); }

    setExcludeTags(tags: string[]): void { this.editor.setExcludeTags([...tags]); }

    setDateFrom(date: string): void { this.editor.setDateFrom(date); }

    setDateTo(date: string): void { this.editor.setDateTo(date); }

    clearFilters(): void { this.editor.clearFilters(); }

    runSearch(): Promise<void> { return this.editor.runSearch(); }
}

function copySearchHit(hit: WikiSearchHit): IMnemeSearchHit {
    return { uri: hit.uri, title: hit.title, tags: [...hit.tags], snippet: hit.snippet, score: hit.score };
}
