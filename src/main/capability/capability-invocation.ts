import { app, type WebContents } from "electron";
import type { CapabilityCallerIdentity } from "../../shared/capability-contract";
import { MAX_INTENT_DEPTH, MAX_OUTSTANDING_INTENTS_PER_HANDLER } from "../../shared/capability-limits";
import { codedError } from "../../shared/coded-error";
import { DisposableStore } from "../../shared/disposable-store";
import { capabilityBackendRegistry } from "./capability-backend-registry";
import { capabilityRegistry } from "./capability-registry";
import type { ResumeOwner } from "../capability-resume/ResumeOwner";
import { onWebContentsGone } from "../ipc/webcontents-lifetime";

export interface MainCapabilityInvocationContext {
    readonly caller: CapabilityCallerIdentity;
    readonly owner: { kind: "window"; webContents: WebContents } | { kind: "service"; boardRoot: string };
    readonly signal: AbortSignal;
    readonly chain: readonly string[];
    readonly depth: number;
    readonly originatingWindowId?: number;
    readonly controller: AbortController;
    readonly requestId?: string;
    readonly parentRequestId?: string;
    /** Set for a board page calling a resume-aware capability; read by backends. */
    readonly resume?: ResumeOwner;
    readonly dispose: () => void;
}

/** Outstanding calls per handler. `open` and `call` take a slot; `channel` has its own limits in its backend. */
export class HandlerSlots {
    private readonly counts = new Map<string, number>();

    isFull(handlerKey: string): boolean {
        return (this.counts.get(handlerKey) ?? 0) >= MAX_OUTSTANDING_INTENTS_PER_HANDLER;
    }

    /** Returns the release, which counts once however often it is called. */
    take(handlerKey: string): () => void {
        this.counts.set(handlerKey, (this.counts.get(handlerKey) ?? 0) + 1);
        let released = false;
        return () => {
            if (released) return;
            released = true;
            const remaining = (this.counts.get(handlerKey) ?? 1) - 1;
            if (remaining) this.counts.set(handlerKey, remaining); else this.counts.delete(handlerKey);
        };
    }
}

export interface CapabilityInvocationInit {
    caller: CapabilityCallerIdentity;
    owner: MainCapabilityInvocationContext["owner"];
    chain: readonly string[];
    depth: number;
    originatingWindowId?: number;
    requestId?: string;
    resume?: ResumeOwner;
    signal?: AbortSignal;
    /** A nested call also ends with its parent; the parent's reason is preferred. */
    parentSignal?: AbortSignal;
    /** Root calls watch their window from creation; nested calls only when a dispatch asks. */
    watchOwner: boolean;
    /** A board page's call ends with its board connection, which gives the detach reason. */
    connectionOwned: boolean;
}

/**
 * The lifetime and limits of one capability call. The first abort wins and its reason is what the caller gets.
 * Watches end in `dispose`, so they must be added before it. Same-window watches fire in the order they were added.
 */
export class CapabilityInvocation implements MainCapabilityInvocationContext {
    readonly caller: CapabilityCallerIdentity;
    readonly owner: MainCapabilityInvocationContext["owner"];
    readonly chain: readonly string[];
    readonly depth: number;
    readonly originatingWindowId?: number;
    readonly requestId?: string;
    readonly resume?: ResumeOwner;
    readonly controller = new AbortController();
    readonly signal = this.controller.signal;
    private readonly releases = new DisposableStore();
    private deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    private readonly connectionOwned: boolean;

    constructor(init: CapabilityInvocationInit) {
        this.caller = init.caller;
        this.owner = init.owner;
        this.chain = [...init.chain];
        this.depth = init.depth;
        this.connectionOwned = init.connectionOwned;
        if (init.originatingWindowId !== undefined) this.originatingWindowId = init.originatingWindowId;
        if (init.requestId !== undefined) this.requestId = init.requestId;
        if (init.resume) this.resume = init.resume;
        const { signal, parentSignal } = init;
        const abort = (): void => this.controller.abort(parentSignal?.reason ?? signal?.reason ?? codedError("cancelled"));
        for (const source of [signal, parentSignal]) {
            if (!source) continue;
            source.addEventListener("abort", abort, { once: true });
            this.releases.add(() => source.removeEventListener("abort", abort));
        }
        if (signal?.aborted || parentSignal?.aborted) abort();
        if (init.watchOwner) this.watchOwner(this.ownerContents);
    }

    get ownerContents(): WebContents | undefined {
        return this.owner.kind === "window" ? this.owner.webContents : undefined;
    }

    assertAncestry(handlerKey: string): void {
        if (this.depth + 1 > MAX_INTENT_DEPTH || this.chain.includes(handlerKey)) throw codedError("cycle");
    }

    assertSlot(slots: HandlerSlots, handlerKey: string): void {
        if (slots.isFull(handlerKey)) throw codedError("busy");
    }

    deadline(timeoutMs: number): number {
        const deadlineAt = Date.now() + timeoutMs;
        if (deadlineAt <= Date.now()) throw codedError("timeout");
        return deadlineAt;
    }

    assertLive(owner?: WebContents): void {
        if (this.signal.aborted || owner?.isDestroyed()) throw codedError("cancelled");
    }

    /** Starts the deadline and the re-authorization on a registry change. */
    arm(options: { deadlineAt: number; reauthorize: () => void; releaseSlot?: () => void }): void {
        this.deadlineTimer = setTimeout(() => this.controller.abort(codedError("timeout")),
            Math.max(0, options.deadlineAt - Date.now()));
        this.releases.add(() => this.clearDeadline());
        if (options.releaseSlot) this.releases.add(options.releaseSlot);
        this.releases.add(capabilityRegistry.onChange(() => {
            try { options.reauthorize(); }
            catch (error) { this.controller.abort(error); }
        }));
    }

    clearDeadline(): void {
        if (this.deadlineTimer) clearTimeout(this.deadlineTimer);
        this.deadlineTimer = undefined;
    }

    own(release: () => void): void {
        this.releases.add(release);
    }

    watchOwner(contents: WebContents | undefined): void {
        if (!contents || this.connectionOwned) return;
        this.releases.add(onWebContentsGone(contents, () => this.controller.abort(codedError("cancelled"))));
    }

    watchTarget(target: WebContents): void {
        this.releases.add(onWebContentsGone(target, (event) =>
            this.controller.abort(codedError(event === "destroyed" ? "handler-closed" : "crashed"))));
    }

    cancelOnQuit(): void {
        const cancel = (): void => this.controller.abort(codedError("cancelled"));
        app.once("before-quit", cancel);
        this.releases.add(() => app.removeListener("before-quit", cancel));
    }

    watchServiceOwner(): void {
        const untrack = capabilityBackendRegistry.watchServiceOwner(this);
        if (untrack) this.releases.add(untrack);
    }

    /** Rejects with the abort reason. Create it before starting work that also listens to the signal. */
    interrupted(): Promise<never> {
        return new Promise<never>((_resolve, reject) => {
            const onAbort = (): void => reject(this.signal.reason);
            if (this.signal.aborted) { onAbort(); return; }
            this.signal.addEventListener("abort", onAbort, { once: true });
            this.releases.add(() => this.signal.removeEventListener("abort", onAbort));
        });
    }

    race<T>(operation: Promise<T>, interrupted = this.interrupted()): Promise<T> {
        return Promise.race([operation, interrupted]);
    }

    readonly dispose = (): void => this.releases.dispose();
}
