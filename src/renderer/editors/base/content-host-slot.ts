import type { HostDescriptor } from "../../../shared/persistence";
import type { IPageHost } from "../../api/pages/IPageHost";
import type { IState } from "../../core/state/state";
import { createEchoGuard } from "../../core/utils/echo-guard";
import { fpBasename } from "../../core/utils/file-path";
import { TraitSet } from "../../core/traits/traits";
import { Subscription } from "../../core/state/events";
import { CONTENT_HOST_TRAIT, type IContentHostTrait } from "./editor-traits";
import type { EditorModelInstance as EditorModel, EditorRestoreOptions, EditorStateBase } from "./EditorModel";
import { TextFileModel } from "../content-host/TextFileModel";
import type { RemoteEditPull } from "../content-host/remote-edits";

export interface ContentHostSlotOwner<T extends EditorStateBase = EditorStateBase> {
    readonly editorId: string;
    readonly id: string;
    readonly traits: TraitSet;
    readonly state: IState<T>;
    readonly descriptorChanged: Subscription<void>;
    page: IPageHost | null;
    /** Virtual owner entry point; preserves subclass domain subscriptions. */
    adoptHost(host: TextFileModel): void;
}

export interface ContentHostTitleContext<T extends EditorStateBase> {
    readonly owner: ContentHostSlotOwner<T>;
    readonly host: TextFileModel;
    readonly currentTitle: string;
    readonly filePath: string | undefined;
    readonly hostTitle: string | undefined;
}

export interface ContentHostSlotOptions<T extends EditorStateBase = EditorStateBase> {
    readonly displayName: () => string;
    readonly stampEditorId?: "owner" | { readonly fixed: string };
    readonly untitledName?: () => string;
    readonly createFallbackHost?: (owner: ContentHostSlotOwner<T>) => TextFileModel;
    readonly resolveTitle?: (context: ContentHostTitleContext<T>) => string | undefined;
    readonly onAttached?: (host: TextFileModel) => void;
    readonly onExtracted?: () => void;
    readonly onHostStateChanged?: (host: TextFileModel) => void;
    /** Writes the editor's still-pending text into the host. Synchronous. */
    readonly flushPendingEdits?: () => void;
    /** Asks for text the editor holds in another frame; see `remote-edits.ts`. */
    readonly pullRemoteEdits?: RemoteEditPull;
}

export interface ContentHostTransferOptions {
    readonly tolerant?: boolean;
}

/** Owns a single editor's content host and its host-lifetime subscriptions. */
export class ContentHostSlot<T extends EditorStateBase = EditorStateBase> {
    private _host: TextFileModel | null = null;
    private _pendingDescriptor: HostDescriptor | undefined;
    private hostUnsubs: Array<() => void> = [];
    private readonly echoGuard = createEchoGuard<string>();
    private readonly contentHandlers = new Set<{ readonly handler: (content: string) => void }>();
    private contentFanout: (() => void) | undefined;
    /** True once the load hook ran for the current host (not merely adopted). */
    private _loaded = false;
    /** The host given to another editor that is not installed yet: still this editor's document. */
    private _lent: TextFileModel | null = null;
    private loanUnsubs: Array<() => void> = [];

    constructor(
        private readonly owner: ContentHostSlotOwner<T>,
        private readonly options: ContentHostSlotOptions<T>,
    ) {
        const trait: IContentHostTrait = {
            extractContentHost: () => this.extract(),
            adoptContentHost: (host) => this.owner.adoptHost(host),
            releaseContentHost: () => this.release(),
        };
        owner.traits.add(CONTENT_HOST_TRAIT, trait);
    }

    get host(): TextFileModel | null {
        return this._host;
    }

    get pendingDescriptor(): HostDescriptor | undefined {
        return this._pendingDescriptor;
    }

    /** The editor's document: its own host, or the one it lent to an editor that is not installed yet. */
    get document(): TextFileModel | null {
        return this._host ?? this._lent;
    }

    get modified(): boolean {
        return this.document?.modified ?? false;
    }

    descriptor(): HostDescriptor | undefined {
        return this.document?.getDescriptor();
    }

    stash(descriptor: HostDescriptor | undefined): void {
        this._pendingDescriptor = descriptor;
    }

    adopt(host: TextFileModel): void {
        this.endLoan();
        this._host = host;
        this.teardownSubscriptions();
        const flush = this.options.flushPendingEdits;
        if (flush) this.registerSubscription(host.addPendingEditsHook(() => flush()));
        const pull = this.options.pullRemoteEdits;
        if (pull) this.registerSubscription(host.remoteEdits.add(pull));
        this.registerSubscription(host.state.subscribe(() => {
            this.owner.descriptorChanged.send(undefined);
            this.options.onHostStateChanged?.(host);
        }));

        const { filePath, title: hostTitle } = host.state.get();
        const currentTitle = this.owner.state.get().title;
        const title = this.options.resolveTitle?.({
            owner: this.owner,
            host,
            currentTitle,
            filePath,
            hostTitle,
        }) ?? (this.options.resolveTitle
            ? undefined
            : hostTitle || (filePath ? fpBasename(filePath) : currentTitle || this.options.untitledName?.() || "untitled"));
        this.owner.state.update((state) => {
            if (title !== undefined) state.title = title;
            const hostId = host.state.get().id;
            if (hostId) state.id = hostId;
        });

        const stamp = this.options.stampEditorId === "owner"
            ? this.owner.editorId
            : this.options.stampEditorId?.fixed;
        if (stamp !== undefined) {
            host.state.update((state) => {
                if (state.editor !== stamp) state.editor = stamp as typeof state.editor;
            });
        }
        if (this.owner.page) host.setPage(this.owner.page);
    }

    extract(): TextFileModel {
        const host = this._host;
        if (!host) {
            throw new Error(`Host already extracted from ${this.options.displayName()} editor`);
        }
        // The owner's waiting edit goes into the host it is leaving.
        this.options.flushPendingEdits?.();
        this.teardownSubscriptions();
        this.options.onExtracted?.();
        this._host = null;
        this._loaded = false;
        this._lent = host;
        // The session save still follows the document, and a save still takes this editor's waiting text.
        this.loanUnsubs = [host.state.subscribe(() => this.owner.descriptorChanged.send(undefined))];
        const flush = this.options.flushPendingEdits;
        if (flush) this.loanUnsubs.push(host.addPendingEditsHook(() => flush()));
        const pull = this.options.pullRemoteEdits;
        if (pull) this.loanUnsubs.push(host.remoteEdits.add(pull));
        return host;
    }

    /** Drop the host without flushing or running hooks: nothing is written into it. */
    release(): void {
        this.endLoan();
        this.teardownSubscriptions();
        this._host = null;
        this._loaded = false;
    }

    transferFrom(oldEditor: EditorModel, options?: ContentHostTransferOptions): TextFileModel | null {
        const trait = oldEditor.traits.get(CONTENT_HOST_TRAIT);
        if (!trait) {
            if (options?.tolerant) return null;
            throw new Error(
                `${this.options.displayName()} editor switchFrom: ${oldEditor.editorId} has no CONTENT_HOST_TRAIT`,
            );
        }
        const host = trait.extractContentHost();
        this.owner.state.update((state) => {
            state.id = oldEditor.id;
        });
        this.owner.adoptHost(host);
        this.attach(host);
        this._loaded = true;
        return host;
    }

    async restore(options?: EditorRestoreOptions): Promise<TextFileModel | null> {
        const current = this._host;
        if (current && this._loaded && current.state.get().restored) {
            this.stash(undefined);
            return current;
        }
        let host = this._host;
        if (!host) {
            host = this._pendingDescriptor
                ? await TextFileModel.fromDescriptor(this._pendingDescriptor)
                : this.options.createFallbackHost?.(this.owner) ?? null;
            if (!host) return null;
            // Hold the host while it loads: a session save during the load must still persist its
            // descriptor, and a failed or aborted load leaves it owned here so dispose releases it.
            this._host = host;
        }
        if (!host.state.get().restored) await host.restore(options);
        this.owner.adoptHost(host);
        this.attach(host);
        this._loaded = true;
        this.stash(undefined);
        return host;
    }

    bootstrap(): void {
        if (!this._host) return;
        this.attach(this._host);
        this._loaded = true;
    }

    /** The load hook runs on read text only: now, or when the failed load succeeds. */
    private attach(host: TextFileModel): void {
        if (!host.loadError) {
            this.options.onAttached?.(host);
            return;
        }
        const off = host.source.loadError.subscribe(() => {
            if (host.loadError) return;
            off();
            this.options.onAttached?.(host);
        });
        this.registerSubscription(off);
    }

    registerSubscription(unsubscribe: () => void): void {
        this.hostUnsubs.push(unsubscribe);
    }

    teardownSubscriptions(): void {
        for (const unsubscribe of this.hostUnsubs) unsubscribe();
        this.hostUnsubs = [];
    }

    write(content: string, byUser?: boolean): void {
        // A late debounced write, a log append or a board write would replace cipher text with plain
        // text that has no password.
        const target = this.document;
        if (!target || target.encrypted || target.loadError) return;
        if (this._host) this.echoGuard.arm(content); // no content subscription while lent
        target.changeContent(content, byUser);
    }

    subscribeContent(handler: (content: string) => void): (() => void) | undefined {
        const host = this._host;
        if (!host) return undefined;
        if (!this.contentFanout) {
            // One host subscription per slot: the echo guard is consumed once per content change and the
            // result fans out to every handler. A guard consumed per handler would let the second handler
            // receive the owner's own write as an external change.
            this.contentFanout = host.state.subscribe(
                (content) => {
                    const nextContent = (content as string) ?? "";
                    if (this.echoGuard.consume(nextContent)) return;
                    for (const entry of [...this.contentHandlers]) entry.handler(nextContent);
                },
                (state) => state.content,
            );
        }
        const entry = { handler };
        this.contentHandlers.add(entry);
        let active = true;
        const unsubscribe = () => {
            if (!active) return;
            active = false;
            this.contentHandlers.delete(entry);
            if (this.contentHandlers.size === 0) {
                this.contentFanout?.();
                this.contentFanout = undefined;
            }
        };
        this.registerSubscription(unsubscribe);
        return unsubscribe;
    }

    /** Returns what mirrors them now, for a snapshot that doesn't come from the state alone. */
    mirrorSettings<S>(
        apply: (saved: S) => void,
        snapshot: (state: T) => S,
        selector?: (state: T) => unknown,
        shouldMirror?: () => boolean,
    ): () => void {
        const host = this._host;
        if (!host) return () => undefined;
        const saved = host.getEditorState<S>(this.owner.editorId);
        if (saved !== undefined) apply(saved);
        const mirror = () => {
            if (shouldMirror && !shouldMirror()) return;
            this._host?.setEditorState<S>(this.owner.editorId, snapshot(this.owner.state.get()));
        };
        this.registerSubscription(selector
            ? this.owner.state.subscribe(mirror, selector)
            : this.owner.state.subscribe(mirror));
        return mirror;
    }

    setPage(page: IPageHost | null): void {
        this._host?.setPage(page);
    }

    async confirmRelease(closing?: boolean): Promise<boolean> {
        const document = this.document;
        return document ? document.confirmRelease(closing) : true;
    }

    async saveState(): Promise<void> {
        const document = this.document;
        if (!document) return;
        // A debounced edit is part of the draft that Duplicate copies.
        document.flushPendingEdits();
        await document.io.saveState();
    }

    /** Disposes only the slot's own host: a lent one belongs to the editor that took it. */
    async dispose(): Promise<void> {
        this.endLoan();
        this.teardownSubscriptions();
        if (this._host) {
            await this._host.dispose();
            this._host = null;
            this._loaded = false;
        }
    }

    private endLoan(): void {
        for (const unsubscribe of this.loanUnsubs) unsubscribe();
        this.loanUnsubs = [];
        this._lent = null;
    }
}
