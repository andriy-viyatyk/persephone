import type { IHighlightResult } from "./ui";

/** One curated control of a surface, with its live visibility. */
export interface IUiElement {
    readonly name: string;
    readonly purpose: string;
    readonly where?: string;
    readonly selector: string;
    readonly visible: boolean;
}

/** A surface with curated controls that a script can list and point at. */
export interface IElementHighlights {
    readonly elements: readonly IUiElement[];
    /** Draw a highlight ring over one control of `elements`, with an optional message. */
    highlight(name: string, message?: string): Promise<IHighlightResult>;
}
