import type { IContentPipe } from "../../api/types/io.pipe";
import { shell } from "../../api/shell";
import { DecryptTransformer } from "../../content/transformers/DecryptTransformer";
import type { TextFileEditorModelState } from "./TextFileModel";

/** The two values that say what a document is. It "is still current" when both are unchanged. */
export interface DocumentSnapshot {
    readonly content: string;
    readonly password: string | undefined;
}

export type DocumentKind = "plain" | "locked" | "unlocked";

export function documentKind(content: string, password: string | undefined): DocumentKind {
    if (password !== undefined) return "unlocked";
    return shell.encryption.isEncrypted(content) ? "locked" : "plain";
}

/** The part of the document state a snapshot is taken from and compared with. */
type DocumentState = Pick<TextFileEditorModelState, "content" | "password">;

export function takeSnapshot(state: DocumentState): DocumentSnapshot {
    return { content: state.content, password: state.password };
}

export function isCurrent(snapshot: DocumentSnapshot, state: DocumentState): boolean {
    return state.content === snapshot.content && state.password === snapshot.password;
}

/** `source` with the cipher stage that `password` asks for. Encrypted documents are UTF-8. */
export function pipeForDocument(source: IContentPipe, password: string | undefined): IContentPipe {
    const pipe = source.clone({ encoding: "utf-8" });
    pipe.removeTransformer("decrypt");
    if (password !== undefined) pipe.addTransformer(new DecryptTransformer(password));
    return pipe;
}
