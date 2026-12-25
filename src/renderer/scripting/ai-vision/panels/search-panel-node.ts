import type { IAiMember } from "ai-vision";
import type { ISearchPanel } from "../../../api/types/page-panels";
import { ExplorerEditor } from "../../../editors/explorer/ExplorerEditorModel";
import { PagePanelNode } from "./page-panel-node";

const SEARCH_PANEL_MEMBERS: readonly IAiMember[] = [
    { name: "query", kind: "property", summary: "Search query."},
    {name: "includePattern", kind: "property", summary: "Include pattern."},
    {name: "excludePattern", kind: "property", summary: "Exclude pattern." },
    { name: "searchFolder", kind: "property", summary: "Search folder."},
    {name: "results", kind: "property", summary: "Copied result rows (first 200), or undefined before a search." },
    { name: "totalMatches", kind: "property", summary: "Total matches."},
    {name: "totalFiles", kind: "property", summary: "Total files with matches." },
    { name: "unreadableCount", kind: "property", summary: "Files and folders the last search could not read." },
    { name: "openSearchResult", kind: "method", signature: "openSearchResult(path, lineNumber?)", summary: "Open a result, navigating this page."},
    {name: "close", kind: "method", signature: "close()", summary: "Close Search." },
];

export class SearchPanelNode extends PagePanelNode implements ISearchPanel {
    protected get kindMembers(): readonly IAiMember[] { return SEARCH_PANEL_MEMBERS; }

    private searchState() {
        const owner = this.owner;
        return owner instanceof ExplorerEditor && this.id === "search" ? owner.searchState : undefined;
    }

    get query(): string | undefined { return this.searchState()?.query; }
    get includePattern(): string | undefined { return this.searchState()?.includePattern; }
    get excludePattern(): string | undefined { return this.searchState()?.excludePattern; }
    get searchFolder(): string | undefined { return this.searchState()?.searchFolder; }
    get results(): readonly Record<string, unknown>[] | undefined {
        return this.searchState()?.results.slice(0, 200).map(result => ({ ...result }));
    }
    get totalMatches(): number | undefined { return this.searchState()?.totalMatches; }
    get totalFiles(): number | undefined { return this.searchState()?.totalFiles; }
    get unreadableCount(): number | undefined { return this.searchState()?.unreadableCount; }

    openSearchResult(path: string, lineNumber?: number): Promise<void> {
        const owner = this.explorerOwner();
        if (!owner) throw new Error("Explorer action unavailable: panel owner is not Explorer.");
        return owner.openSearchResult(path, lineNumber);
    }
}
