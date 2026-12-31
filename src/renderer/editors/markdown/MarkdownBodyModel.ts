import type { Cleanup } from "../../../shared/disposable-store";
import { TComponentState } from "../../core/state/state";
import { ComponentQueue } from "../../core/state/ComponentQueue";

export interface MarkdownBodyState {
    compactMode: boolean;
}

export interface MarkdownBodyHostState {
    content: string;
    filePath?: string;
    title: string;
}

export interface MarkdownBodyStateStore<T> {
    get(): T;
    subscribe(listener: () => void): Cleanup;
    subscribe<R>(listener: (value: R) => void, selector: (state: T) => R): Cleanup;
}

export interface MarkdownBodyHost {
    readonly state: MarkdownBodyStateStore<MarkdownBodyHostState>;
}

/** What a model asks of its body; before the body is there, it waits in the queue. */
export type MarkdownQueueEvent =
    | { type: "focus" }
    | { type: "anchor"; fragment: string }
    /** Open or close every collapsible `<details>` section of the rendered document. */
    | { type: "setDetailsOpen"; open: boolean }
    | { type: "openSearch" }
    | { type: "closeSearch" }
    | { type: "find"; text: string }
    | { type: "nextMatch" }
    | { type: "prevMatch" };

/** What the find bar says; the kit's `FindBar` has all of it. */
export interface MarkdownSearch {
    readonly isOpen: boolean;
    readonly text: string;
    readonly count: number;
    readonly place: number;
}

export interface MarkdownBodyViewPort {
    renderedHtml(): string;
    readonly search: MarkdownSearch;
}

export interface MarkdownBodyModel {
    readonly state: MarkdownBodyStateStore<MarkdownBodyState>;
    readonly host?: MarkdownBodyHost | null;
    readonly page?: object | null;
    readonly queue: { subscribe(handler: (event: MarkdownQueueEvent) => void): Cleanup };
    /** Number of collapsible `<details>` sections in the rendered document; optional for hosts without a toolbar. */
    setDetailsCount?(count: number): void;
    attachViewPort?(port: MarkdownBodyViewPort): () => void;
    followLink(href: string): boolean;
}

const DEFAULT_HOST_STATE: MarkdownBodyHostState = { content: "", filePath: undefined, title: "" };

export interface StandaloneMarkdownBodyModel {
    readonly model: MarkdownBodyModel;
    readonly hostState: TComponentState<MarkdownBodyHostState>;
    readonly queue: ComponentQueue<MarkdownQueueEvent>;
}

/** The model of a body without an editor, such as a guide on the About page. */
export function createStandaloneMarkdownBodyModel(
    followLink: (href: string) => boolean,
): StandaloneMarkdownBodyModel {
    const hostState = new TComponentState<MarkdownBodyHostState>({ ...DEFAULT_HOST_STATE });
    const queue = new ComponentQueue<MarkdownQueueEvent>();
    const model: MarkdownBodyModel = {
        state: new TComponentState<MarkdownBodyState>({ compactMode: false }),
        host: { state: hostState },
        queue,
        followLink,
    };
    return { model, hostState, queue };
}
