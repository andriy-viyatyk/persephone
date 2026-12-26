import type { EditorModelInstance as EditorModel } from "../base/EditorModel";

/*
 * The asynchronous step before the synchronous `flushPendingEdits()`: an editor that holds text in another
 * frame has to be asked for it. No promise when nobody has to be asked, so callers write
 * `const pull = ...pull(); if (pull) { await pull; ... }` and other editors keep their timing.
 */

/** Asks one holder for its waiting text. The promise never rejects. */
export type RemoteEditPull = () => Promise<void> | undefined;

export function joinPulls(pulls: readonly (Promise<void> | undefined)[]): Promise<void> | undefined {
    const waiting = pulls.filter((pull): pull is Promise<void> => !!pull);
    return waiting.length ? Promise.all(waiting).then((): void => undefined) : undefined;
}

/** The remote holders of one document's text. */
export class RemoteEdits {
    private readonly sources = new Set<RemoteEditPull>();

    add(source: RemoteEditPull): () => void {
        this.sources.add(source);
        return () => { this.sources.delete(source); };
    }

    pull(): Promise<void> | undefined {
        return joinPulls([...this.sources].map((source) => source()));
    }
}

export function pullEditorsEdits(editors: readonly EditorModel[]): Promise<void> | undefined {
    return joinPulls(editors.map((editor) => editor.contentHost?.remoteEdits.pull()));
}
