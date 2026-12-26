import { t } from "../../../shared/i18n/t";
import { errMessage } from "../../../shared/utils";
import { ui } from "../../api/ui";
import { shell } from "../../api/shell";
import { DecryptionError } from "../../api/shell/encryption";
import { TEXT_NAVIGATION_TRAIT } from "../base/editor-traits";
import {
    documentKind, isCurrent, pipeForDocument, takeSnapshot,
    type DocumentKind, type DocumentSnapshot,
} from "./document-state";
import type { TextFileEditorModelState, TextFileModel } from "./TextFileModel";
import type { IContentPipe } from "../../api/types/io.pipe";

/** The next document an operation computed. `edited` marks it modified; lock and unlock do not. */
interface DocumentChange {
    content: string;
    password: string | undefined;
    edited: boolean;
}

/**
 * Encryption as document state. Every operation computes the next content from the document in
 * memory, in the document queue, and applies it with one `transition`. Nothing here writes the file.
 */
export class TextFileEncryptionModel {
    constructor(private model: TextFileModel) {}

    private get kind(): DocumentKind {
        const { content, password } = this.model.state.get();
        return documentKind(content, password);
    }

    get encrypted(): boolean {
        return this.kind === "locked";
    }

    get decrypted(): boolean {
        return this.kind === "unlocked";
    }

    get withEncryption(): boolean {
        return this.kind !== "plain";
    }

    /** Encrypt a plain document (it becomes locked), or change an unlocked document's password. */
    encrypt = async (password: string): Promise<void> => {
        await this.change(async (now) => {
            switch (documentKind(now.content, now.password)) {
                case "locked":
                    this.warn(t("editors.fileAlreadyEncrypted"));
                    return undefined;
                case "unlocked":
                    return { content: now.content, password, edited: true };
                default:
                    return {
                        content: await shell.encryption.encrypt(now.content, password),
                        password: undefined,
                        edited: true,
                    };
            }
        });
    };

    /** Lock: encrypt the text in memory with the current password. */
    encryptWithCurrentPassword = async (): Promise<void> => {
        await this.change(async (now) => {
            if (now.password === undefined) {
                this.warn(t("editors.noPasswordSetForEncryption"));
                return undefined;
            }
            return {
                content: await shell.encryption.encrypt(now.content, now.password),
                password: undefined,
                edited: false,
            };
        });
    };

    /** Unlock: decrypt the text in memory. False for a wrong password or a document that is not locked. */
    decrypt = (password: string): Promise<boolean> => this.change(async (now) => {
        if (documentKind(now.content, now.password) !== "locked") return undefined;
        return {
            content: await shell.encryption.decrypt(now.content, password),
            password,
            edited: false,
        };
    });

    /** Remove encryption from an unlocked document. The next save writes plain text. */
    makeUnencrypted = async (): Promise<void> => {
        await this.change(async (now) => now.password === undefined
            ? undefined
            : { content: now.content, password: undefined, edited: true });
    };

    /** A document that was never read must not be encrypted: that would be a new, empty text. */
    private refuseUnread(): boolean {
        if (!this.model.loadError) return false;
        this.warn(t("editors.notSavedUnread", { title: this.model.title }));
        return true;
    }

    private warn(message: string): void {
        void ui.notify(message, "warning", undefined, this.model.page);
    }

    showEncryptionDialog = async (message?: string) => {
        if (this.refuseUnread()) return;
        const kind = this.kind;
        const mode = kind === "locked" ? "decrypt" : kind === "unlocked" ? "change" : "encrypt";
        const password = await ui.password({
            mode,
            message: message ?? (mode === "change" ? t("dialogs.passwordChangeNotice") : undefined),
        }, this.model.page);
        if (!password) return;

        if (mode === "decrypt") {
            await this.decrypt(password);
        } else {
            await this.encrypt(password);
        }
        this.model.page?.mainEditor?.traits.get(TEXT_NAVIGATION_TRAIT)?.focus();
    };

    /** Run one operation in the document queue; compute again when the document changed meanwhile.
     *  Editors write late (debounce): their pending text is flushed before the snapshot and again
     *  before the "still current" test, so no edit is left behind for the locked document to reject. */
    private change(
        compute: (now: DocumentSnapshot) => Promise<DocumentChange | undefined>,
    ): Promise<boolean> {
        if (this.refuseUnread()) return Promise.resolve(false);
        return this.model.source.queue.run(async () => {
            for (;;) {
                if (this.model.io.isDisposed) return false;
                const pull = this.model.remoteEdits.pull();
                if (pull) {
                    await pull;
                    if (this.model.io.isDisposed) return false;
                }
                this.model.flushPendingEdits();
                const now = takeSnapshot(this.model.state.get());
                try {
                    const next = await compute(now);
                    if (this.model.io.isDisposed) return false;
                    const late = this.model.remoteEdits.pull();
                    if (late) {
                        await late;
                        if (this.model.io.isDisposed) return false;
                    }
                    this.model.flushPendingEdits(); // typed during `compute`
                    if (!isCurrent(now, this.model.state.get())) continue;
                    if (!next) return false;
                    this.transition(next);
                    return true;
                } catch (error) {
                    if (!isCurrent(now, this.model.state.get())) continue;
                    this.warn(error instanceof DecryptionError ? t(error.messageKey) : errMessage(error, "Unknown encryption error"));
                    return false;
                }
            }
        });
    }

    /** Pipe stage, content, password, flags and encoding change together, with no await between. */
    private transition({ content, password, edited }: DocumentChange): void {
        const before = takeSnapshot(this.model.state.get());
        const pipe = this.model.pipe;
        // Cloned first: a clone that throws leaves the document as it was.
        if (pipe) this.model.io.setSource({ pipe: pipeForDocument(pipe, password) });
        this.model.state.update((s) => {
            s.content = content;
            s.password = password;
            s.encrypted = documentKind(content, password) === "locked";
            s.encoding = "utf-8";
            if (edited) {
                s.modified = true;
                s.temp = false;
            }
        });
        this.model.source.rebase(before, { content, password }, edited);
        if (this.model.state.get().modified) this.model.io.markModificationUnsaved();
    }

    /** A text read from the source: the stage follows its password; `modified` is the caller's. Call in the queue. */
    applySource(
        { content, password, encoding }: { content: string; password: string | undefined; encoding: string | undefined },
        also?: (state: TextFileEditorModelState) => void,
    ): void {
        const pipe = this.model.pipe;
        const stored = password === undefined ? encoding : "utf-8";
        if (pipe && (password !== this.model.state.get().password || pipe.encoding !== stored)) {
            let next: IContentPipe;
            if (password === undefined) {
                next = pipe.clone({ encoding: stored, remembered: true });
                next.removeTransformer("decrypt");
            } else {
                next = pipeForDocument(pipe, password);
            }
            this.model.io.setSource({ pipe: next });
        }
        this.model.state.update((s) => {
            s.content = content;
            s.password = password;
            s.encrypted = documentKind(content, password) === "locked";
            s.encoding = stored;
            also?.(s);
        });
    }
}
