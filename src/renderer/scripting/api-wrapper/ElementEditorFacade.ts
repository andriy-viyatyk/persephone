import type { IAiElementDeclaration } from "ai-vision";
import type { EditorModelInstance } from "../../editors/base/EditorModel";
import type { IElementHighlights, IUiElement } from "../../api/types/element-highlights";
import type { IHighlightResult } from "../../api/types/ui";
import { createElementSet, readElements, runHighlight, type ElementSet } from "../ai-vision/element-highlights";
import { activatePageAndWaitForLayout, pageScopeSelector } from "../ai-vision/page-elements";
import { assertCallerMayAccessPage } from "../page-caller-access";
import { EditorFacadeBase } from "./EditorFacadeBase";

type ElementDeclarations = readonly IAiElementDeclaration[] | (() => readonly IAiElementDeclaration[]);

/** An editor facade with curated controls: `elements` and `highlight` are real members that ask who is calling. */
export abstract class ElementEditorFacade<TEditor extends EditorModelInstance>
    extends EditorFacadeBase<TEditor> implements IElementHighlights {
    readonly #declarations: ElementDeclarations;
    readonly #highlightOptions?: { all?: boolean };

    protected constructor(id: string, name: string, declarations: ElementDeclarations, highlightOptions?: { all?: boolean }) {
        super(id, name);
        this.#declarations = declarations;
        this.#highlightOptions = highlightOptions;
    }

    /** Declarations and page are read at each call. */
    protected override elementSet(): ElementSet {
        const pageId = this.pageId;
        const declarations = typeof this.#declarations === "function" ? this.#declarations() : this.#declarations;
        return createElementSet(declarations, {
            scopeSelector: pageId ? pageScopeSelector(pageId) : undefined,
            beforeHighlight: pageId ? () => activatePageAndWaitForLayout(pageId) : undefined,
            ...(this.#highlightOptions ? { highlightOptions: this.#highlightOptions } : {}),
        });
    }

    get elements(): readonly IUiElement[] {
        this.assertCaller();
        return readElements(this.elementSet());
    }

    highlight(name: string, message?: string): Promise<IHighlightResult> {
        this.assertCaller();
        return runHighlight(this.elementSet(), name, message);
    }

    private assertCaller(): void {
        assertCallerMayAccessPage(this.editorModel?.page, this.callerOrigin);
    }
}
