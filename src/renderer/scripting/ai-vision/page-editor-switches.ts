import { EditorId } from "../../../shared/editor-ids";
import type { IPageHost } from "../../api/pages/IPageHost";
import { editorCatalog } from "../../editors/base/editor-catalog";
import { activatePageAndWaitForLayout, pageScopeSelector } from "./page-elements";
import { createElementSet, PageElementNode, type ElementSet } from "./element-highlights";
import type {
    IAiElementDeclaration,
    IAiMember,
    IAiVisible,
    IAiVisionDescriptor,
} from "ai-vision";
import type { IEditorSwitchOption, IPageEditorSwitches } from "../../api/types/page-editor-switches";

const SWITCH_ELEMENTS: readonly IAiElementDeclaration[] = [
    { name: "page-editor-switch", purpose: "The page toolbar's editor switch control.", selector: '[data-name="page-editor-switch"]', where: "last control on the page toolbar; on a board, after the board's own controls" },
];

const SWITCH_MEMBERS: readonly IAiMember[] = [
    { name: "current", kind: "property", summary: "The current editor id; empty for an editorless page." },
    { name: "options", kind: "property", summary: "The toolbar's switch candidates as { id, label, title? } objects, including board and install entries." },
    { name: "switchTo", kind: "method", signature: "switchTo(id)", summary: "Switch to any registered editor id, not only one in options.", help: "The switch is verified after it completes; the same id is a no-op. If the editor did not change, the call throws: the user may have declined the release prompt, or the page has no file to rebuild over. A page with content from a Tor or proxied page refuses a board that the user installed with `routed-page`; the user switches it in the toolbar." },
];

export class PageEditorSwitchesNode extends PageElementNode implements IPageEditorSwitches, IAiVisible {
    constructor(private readonly hostProvider: () => IPageHost | null, assertAccess?: () => void) {
        super(assertAccess);
    }

    private get host(): IPageHost | null {
        return this.hostProvider();
    }

    private get mainEditor() {
        return this.host?.mainEditor ?? null;
    }

    /** Empty when the page has no editor at all, such as a tab left open after its editor was closed.
     *  Reporting "monaco" there would contradict `page.editor`, which reports no
     *  editor, and would invite a switchTo() against a page with nothing to rebuild over. */
    get current(): string {
        const host = this.host;
        if (host && !host.mainEditor) return "";
        return this.mainEditor?.editorId
            ?? host?.mainEditor?.contentHost?.state.get().editor
            ?? EditorId.monaco;
    }

    get options(): readonly IEditorSwitchOption[] {
        const editor = this.mainEditor;
        return editor ? editorCatalog.switchOptions(editor).map(({ id, label, title }) => ({ id, label, title })) : [];
    }

    async switchTo(id: string): Promise<void> {
        if (this.current === id) return;
        const host = this.host;
        if (!host?.switchMainEditor) throw new Error("Page is no longer attached.");

        await host.switchMainEditor(id);
        if (host.mainEditor?.editorId !== id) {
            throw new Error(
                `Editor switch to "${id}" did not complete. The release prompt may have been declined, or the page may have no file to rebuild over.`,
            );
        }
    }

    protected elementSet(): ElementSet {
        const host = this.host;
        return createElementSet(SWITCH_ELEMENTS, {
            scopeSelector: host ? pageScopeSelector(host.id) : undefined,
            beforeHighlight: host ? () => activatePageAndWaitForLayout(host.id) : undefined,
        });
    }

    get aiVision(): IAiVisionDescriptor {
        const set = this.elementSet();
        return {
            kind: "PageEditorSwitches",
            summary: "The page's current editor and the editors it can switch to.",
            members: [...SWITCH_MEMBERS, ...set.members],
            elements: set.declarations,
            summarize: () => ({ kind: "PageEditorSwitches", current: this.current, options: this.options }),
        };
    }
}
