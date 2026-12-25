import type { ICompareMode, IComparePair } from "../../api/types/compare";
import type { PagesModel } from "../../api/pages/PagesModel";
import { activatePageAndWaitForLayout, pageScopeSelector } from "./page-elements";
import type { IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import { createElementSet, PageElementNode, type ElementSet } from "./element-highlights";
import { assertCallerMayAccessPage } from "../page-caller-access";
import type { ScriptOrigin } from "../script-origin";

const COMPARE_ELEMENTS = [
    { name: "compare-root", purpose: "The compare surface: side-by-side diff and toolbar.", where: "active page area, in place of the editor" },
    { name: "compare-exit", purpose: "Leave compare mode.", where: "compare toolbar, at the exit end" },
] as const;

const COMPARE_MEMBERS: readonly IAiMember[] = [
    { name: "pairs", kind: "property", summary: "Active pairs: left/right page ids, titles and file paths." },
    { name: "enter", kind: "method", signature: "enter(pageId)", summary: "Enter compare mode for the grouped pair holding this page; throws if not grouped or not comparable." },
    { name: "exit", kind: "method", signature: "exit(pageId)", summary: "Leave compare mode for the pair holding this page; throws if it is not comparing." },
];

interface ComparePairIds {
    readonly resolvedPageId: string;
    readonly leftPageId?: string;
    readonly rightPageId?: string;
}

export class CompareModeNode extends PageElementNode implements ICompareMode, IAiVisible {
    constructor(private readonly pages: PagesModel, private readonly origin?: ScriptOrigin) {
        super();
    }

    /** The controls belong to the active pair, so both of its pages decide. */
    protected override assertAccess(): void {
        const pair = this.activePair();
        if (!pair) return;
        for (const pageId of [pair.leftPageId, pair.rightPageId]) {
            assertCallerMayAccessPage(this.pages.query.findPage(pageId), this.origin);
        }
    }

    get pairs(): readonly IComparePair[] {
        const state = this.pages.state.get();
        const pairs: IComparePair[] = [];
        for (const leftPageId of state.compareGroups) {
            const rightPageId = state.leftRight.get(leftPageId);
            const leftPage = this.pages.query.findPage(leftPageId);
            const rightPage = rightPageId ? this.pages.query.findPage(rightPageId) : undefined;
            if (!leftPage || !rightPage || !rightPageId) continue;
            // A user's session-only page gives no title or address here, whoever asks.
            const leftHidden = leftPage.sourceSession?.privacy === "user";
            const rightHidden = rightPage.sourceSession?.privacy === "user";
            const leftFilePath = leftHidden ? undefined : leftPage.mainEditor?.filePath;
            const rightFilePath = rightHidden ? undefined : rightPage.mainEditor?.filePath;
            pairs.push({
                leftPageId,
                rightPageId,
                leftTitle: leftHidden ? "Private page" : leftPage.title,
                rightTitle: rightHidden ? "Private page" : rightPage.title,
                ...(leftFilePath ? { leftFilePath } : {}),
                ...(rightFilePath ? { rightFilePath } : {}),
            });
        }
        return pairs;
    }

    enter(pageId: string): void {
        const pair = this.resolvePair(pageId);
        if (!pair.leftPageId || !pair.rightPageId) {
            throw new Error(
                `Cannot enter compare mode for requested page ${JSON.stringify(pageId)} `
                + `resolved as ${JSON.stringify(pair.resolvedPageId)}: no grouped pair exists.`,
            );
        }
        if (!this.pages.query.canCompare(pair.leftPageId, pair.rightPageId)) {
            throw new Error(
                `Cannot enter compare mode for pages ${JSON.stringify(pair.leftPageId)} and `
                + `${JSON.stringify(pair.rightPageId)}: the grouped pair is not comparable.`,
            );
        }
        if (!this.pages.layout.enterCompareMode(pageId)) {
            throw new Error(
                `Cannot enter compare mode for pages ${JSON.stringify(pair.leftPageId)} and `
                + `${JSON.stringify(pair.rightPageId)}: compare entry failed after preflight.`,
            );
        }
    }

    exit(pageId: string): void {
        const pair = this.resolvePair(pageId);
        if (!pair.leftPageId || !pair.rightPageId) {
            throw new Error(
                `Cannot exit compare mode for requested page ${JSON.stringify(pageId)} `
                + `resolved as ${JSON.stringify(pair.resolvedPageId)}: no grouped pair exists.`,
            );
        }
        if (!this.pages.query.isInCompareMode(pair.resolvedPageId).active) {
            throw new Error(
                `Cannot exit compare mode for pages ${JSON.stringify(pair.leftPageId)} and `
                + `${JSON.stringify(pair.rightPageId)}: compare mode is inactive.`,
            );
        }
        this.pages.layout.exitCompareMode(pageId);
    }

    protected elementSet(): ElementSet {
        const activePair = this.activePair();
        const scopePageId = activePair?.leftPageId ?? "__no_active_compare_pair__";
        return createElementSet(COMPARE_ELEMENTS, {
            scopeSelector: pageScopeSelector(scopePageId),
            beforeHighlight: activePair
                ? () => activatePageAndWaitForLayout(activePair.leftPageId)
                : undefined,
        });
    }

    get aiVision(): IAiVisionDescriptor {
        const set = this.elementSet();
        return {
            kind: "CompareMode",
            summary: "Compare mode for grouped page pairs; to open two files compared, use pages.openDiff.",
            members: [...COMPARE_MEMBERS, ...set.members],
            help: "elements belong to the active pair; highlighting one activates the pair's left page first.",
            elements: set.declarations,
            summarize: () => ({ kind: "CompareMode", pairs: this.pairs }),
        };
    }

    private resolvePair(pageId: string): ComparePairIds {
        const state = this.pages.state.get();
        const resolvedPageId = this.pages.query.findPage(pageId)?.id ?? pageId;
        const rightPageId = state.leftRight.get(resolvedPageId);
        if (rightPageId) return { resolvedPageId, leftPageId: resolvedPageId, rightPageId };
        const leftPageId = state.rightLeft.get(resolvedPageId);
        if (leftPageId) return { resolvedPageId, leftPageId, rightPageId: resolvedPageId };
        return { resolvedPageId };
    }

    private activePair(): { leftPageId: string; rightPageId: string } | undefined {
        const activePageId = this.pages.query.activePage?.id;
        if (!activePageId) return undefined;
        const state = this.pages.state.get();
        if (state.compareGroups.has(activePageId)) {
            const rightPageId = state.leftRight.get(activePageId);
            if (rightPageId) return { leftPageId: activePageId, rightPageId };
        }
        const leftPageId = state.rightLeft.get(activePageId);
        if (leftPageId && state.compareGroups.has(leftPageId)) {
            return { leftPageId, rightPageId: activePageId };
        }
        return undefined;
    }
}
