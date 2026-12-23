import type { EditorModelInstance as EditorModel } from "../../editors/base";
import type { EditorReleaseReason } from "../../editors/base/EditorModel";

export interface NavigationTicket {
    /** Aborted when a newer navigation starts or the page leaves the window. */
    readonly signal: AbortSignal;
    /** The owner of the ticket calls this once, in `finally`. */
    end(): void;
}

/** A page's leaving rules: which navigation is current, and the "save changes?" question and its answer. */
export class PageLeave {
    private current?: AbortController;
    private running = 0;
    private accepted?: { document: object; stamp: unknown; modified: boolean };
    private readonly asking = new Map<object, Promise<boolean>>();

    begin(): NavigationTicket {
        this.current?.abort();
        const controller = this.current = new AbortController();
        this.running++;
        let ended = false;
        return {
            signal: controller.signal,
            end: () => {
                if (ended) return;
                ended = true;
                // An answer is good only for the navigations that overlap the one it was given to.
                if (--this.running === 0) this.accepted = undefined;
            },
        };
    }

    cancel(): void {
        this.current?.abort();
    }

    /** The only way a page asks about one editor: a second request joins the open question. */
    ask(editor: EditorModel, reason: EditorReleaseReason = "normal"): Promise<boolean> {
        const document = editor.contentHost ?? editor;
        const pending = this.asking.get(document);
        if (pending) return pending;
        if (reason !== "normal") return editor.confirmReleaseFor(reason);
        const answer: Promise<boolean> = editor.confirmReleaseFor(reason)
            .finally(() => { this.asking.delete(document); });
        this.asking.set(document, answer);
        return answer;
    }

    /** True when the user's last "yes" still describes the document. */
    covers(editor: EditorModel): boolean {
        editor.contentHost?.flushPendingEdits();
        const given = this.accepted;
        return !!given && given.document === (editor.contentHost ?? editor)
            && given.stamp === editor.unsavedStamp() && given.modified === editor.modified;
    }

    async confirmLeave(editor: EditorModel): Promise<boolean> {
        editor.contentHost?.flushPendingEdits();
        const answer = this.ask(editor);
        // Read after the question started: `confirmRelease` first writes pending data, then waits for the user.
        const stamp = editor.unsavedStamp();
        if (!(await answer)) return false;
        this.accepted = { document: editor.contentHost ?? editor, stamp, modified: editor.modified };
        return true;
    }
}
