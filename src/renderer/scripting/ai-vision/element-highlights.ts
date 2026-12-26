import type { IAiElementDeclaration } from "ai-vision";
import { createElements, type CreateElementsOptions } from "ai-vision/dom";
import { ui } from "../../api/ui";
import type { IElementHighlights, IUiElement } from "../../api/types/element-highlights";
import type { IHighlightResult } from "../../api/types/ui";

/** `createElements` plus the declarations it was made from: what a descriptor and the real members both need. */
export type ElementSet = ReturnType<typeof createElements> & { readonly declarations: readonly IAiElementDeclaration[] };

export function createElementSet(declarations: readonly IAiElementDeclaration[], options: CreateElementsOptions): ElementSet {
    return { ...createElements(declarations, ui.highlightElement.bind(ui), options), declarations };
}

export function readElements(set: ElementSet): readonly IUiElement[] {
    // createElements always serves "elements".
    return set.provide("elements")!.value as readonly IUiElement[];
}

export async function runHighlight(set: ElementSet, name: string, message?: string): Promise<IHighlightResult> {
    // createElements always serves "highlight".
    const highlight = set.provide("highlight")!.value as (name: string, message?: string) => Promise<IHighlightResult>;
    return highlight(name, message);
}

/** A page node with curated controls: `elements` and `highlight` are real members that ask who is calling. */
export abstract class PageElementNode implements IElementHighlights {
    constructor(private readonly access: () => void = () => {}) {}

    protected assertAccess(): void { this.access(); }

    /** The controls of this node, with the same scope and options for the descriptor and the members. */
    protected abstract elementSet(): ElementSet;

    get elements(): readonly IUiElement[] {
        this.assertAccess();
        return readElements(this.elementSet());
    }

    highlight(name: string, message?: string): Promise<IHighlightResult> {
        this.assertAccess();
        return runHighlight(this.elementSet(), name, message);
    }
}
