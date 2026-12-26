import type { PageModel } from "../../api/pages/PageModel";
import type { IPageHistory, IPageHistoryEntry } from "../../api/types/page-history";
import type { IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";

const HISTORY_MEMBERS: readonly IAiMember[] = [
    { name: "canGoBack", kind: "property", summary: "Whether Back has a destination." },
    { name: "canGoForward", kind: "property", summary: "Whether Forward has a destination." },
    { name: "entries", kind: "property", summary: "{ back, forward } stacks of { title, filePath, target }, oldest first; the last entry is next." },
    { name: "back", kind: "method", signature: "back() -> boolean", summary: "Go back; true when the move happened." },
    { name: "forward", kind: "method", signature: "forward() -> boolean", summary: "Go forward; true when the move happened." },
];

/** Script-facing, read-only projection of a page's navigation history. */
export class PageHistoryNode implements IPageHistory, IAiVisible {
    constructor(private readonly pageProvider: () => PageModel | undefined) {}

    get canGoBack(): boolean { return this.pageProvider()?.history.canGoBack ?? false; }
    get canGoForward(): boolean { return this.pageProvider()?.history.canGoForward ?? false; }

    get entries(): {
        readonly back: readonly IPageHistoryEntry[];
        readonly forward: readonly IPageHistoryEntry[];
    } {
        const snapshot = this.pageProvider()?.history.snapshot();
        const project = (entry: { title: string; filePath: string; target: string }) => ({
            title: entry.title,
            filePath: entry.filePath,
            target: entry.target,
        });
        return {
            back: (snapshot?.back ?? []).map(project),
            forward: (snapshot?.forward ?? []).map(project),
        };
    }

    async back(): Promise<boolean> {
        return (await this.pageProvider()?.history.back()) ?? false;
    }

    async forward(): Promise<boolean> {
        return (await this.pageProvider()?.history.forward()) ?? false;
    }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "PageHistory",
            summary: "This page's Back and Forward history (files and pages it showed).",
            members: HISTORY_MEMBERS,
            help: "back() and forward() return false for an empty stack, a cancellation or an interceptor taking the request, and reject on a navigation error. This is not a browser page's web history; drive that through pages[i].editor.",
            summarize: () => ({
                kind: "PageHistory",
                canGoBack: this.canGoBack,
                canGoForward: this.canGoForward,
                entries: this.entries,
            }),
        };
    }
}
