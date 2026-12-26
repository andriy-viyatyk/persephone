import { isCapabilityErrorCode } from "../../shared/capability-constants";
import { capabilityRegistry, type CapabilityRegistration } from "./capability-registry";
import { randomUUID } from "node:crypto";
import { MAX_INTENT_PAYLOAD_BYTES } from "../../shared/capability-limits";
import type { CapabilityCallerIdentity, CapabilityJson } from "../../shared/capability-contract";
import { errMessage } from "../../shared/utils";
import type { WebContents } from "electron";
import type { ChannelDelivery } from "../ipc/channel-delivery";
import { BrowserWindow } from "electron";
import { openWindows } from "../windows/open-windows";
import type { BoundOpenDispatch, CapabilityOutcome, CapabilityKey, CapabilityProvider } from "../../ipc/capability-bus-channels";
import { BoardRoot } from "../../shared/board/board-root";
import { boardRootDigest } from "../board/board-root-hashes";
import { codedError, isCoded } from "../../shared/coded-error";
import { requestRenderer, RENDERER_REQUEST_NO_TIMEOUT } from "../ipc/renderer-rpc";
import type { OpenedCapabilityChannel } from "./capability-backend";
import { capabilityBackendRegistry } from "./capability-backend-registry";
import { boardLinkWindowRouter } from "../board/board-link-window-router";
import type { ResumeOwner } from "../capability-resume/ResumeOwner";
import { CapabilityInvocation, HandlerSlots, type MainCapabilityInvocationContext } from "./capability-invocation";
import type { SourceSession } from "../../shared/source-session";

export type { MainCapabilityInvocationContext };

export type CapabilityCaller = { kind: "platform" | "agent" } | { kind: "board-page" | "board-service"; provider: string };
export interface CapabilityOptions { version?: number; provider?: string; filter?: { mime?: string; representation?: string }; forOpen?: boolean }
export interface BoundCapability { caller: CapabilityCaller; registration: CapabilityRegistration; filter?: CapabilityOptions["filter"] }
export interface CapabilityCallContext {
    invocation: CapabilityInvocation;
    target?: WebContents;
    deadlineMs?: number;
    /** Window-selection request from an app window link pipeline; the capability client sets it only for platform callers. */
    linkHandler?: boolean;
    /** How the page an open creates is kept; set by the capability client for platform callers only. */
    sourceSession?: SourceSession | false;
    channelDelivery?: ChannelDelivery;
}

export interface InvocationRequest {
    signal?: AbortSignal;
    owner?: WebContents;
    target?: WebContents;
    parentRequestId?: string;
    /** Page owner for a resume-aware capability; the router only carries it to the backend. */
    resume?: ResumeOwner;
}

function checkedJson(value: unknown, maxBytes = MAX_INTENT_PAYLOAD_BYTES): CapabilityJson {
    const ancestors = new Set<object>();
    const visit = (item: unknown): void => {
        if (item === null || typeof item === "string" || typeof item === "boolean") return;
        if (typeof item === "number" && Number.isFinite(item)) return;
        if (typeof item !== "object" || item === null || ancestors.has(item)) throw codedError("rejected", "Value must be JSON.");
        if (!Array.isArray(item) && Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) throw codedError("rejected", "Value must be JSON.");
        ancestors.add(item);
        if (Array.isArray(item)) {
            for (let index = 0; index < item.length; index++) {
                if (!Object.hasOwn(item, index)) throw codedError("rejected", "Value must be JSON.");
                visit(item[index]);
            }
        } else for (const child of Object.values(item)) visit(child);
        ancestors.delete(item);
    };
    try {
        visit(value);
        const serialized = JSON.stringify(value);
        if (Buffer.byteLength(serialized, "utf8") > maxBytes) throw codedError("payload-too-large");
        return JSON.parse(serialized) as CapabilityJson;
    } catch (error) {
        if ((error as { code?: string })?.code === "payload-too-large") throw error;
        throw codedError("rejected", "Value must be JSON.");
    }
}

function toOpenError(error: unknown): Error {
    const code = isCoded(error) ? error.code : undefined;
    if (code && isCapabilityErrorCode(code)) return codedError(code, errMessage(error, code));
    if (code === "window-unavailable") return codedError("handler-closed", errMessage(error, "handler-closed"));
    return codedError("rejected", errMessage(error, "rejected"));
}

function toCallError(error: unknown): Error {
    const code = (error as { code?: unknown } | null)?.code;
    if (typeof code === "string" && isCapabilityErrorCode(code)) return codedError(code, errMessage(error, code));
    if (code === "service-exited" || code === "process-exit-before-ready" || code === "service-failed") return codedError("crashed");
    if (code === "quit" || code === "service-not-declared") return codedError("handler-closed");
    return codedError("rejected", "Capability call failed.");
}

function toChannelError(error: unknown): Error {
    const code = (error as { code?: unknown } | null)?.code;
    if (typeof code === "string" && isCapabilityErrorCode(code)) return codedError(code, errMessage(error, code));
    return codedError("handler-closed", errMessage(error, "Channel establishment failed."));
}

type CallerBoard = NonNullable<ReturnType<typeof capabilityRegistry.board>>;

/**
 * Throws `permission-denied` unless a board caller declared `uses` for this registration's id and version, and a
 * board-service caller may start services. Returns the caller's board, or `undefined` for a platform or agent caller
 * (nothing to check). Backends pass their own `message`; they keep their extra checks (registration, agent, grants).
 */
export function assertCallerUses(bound: BoundCapability, message = "Capability permission denied."): CallerBoard | undefined {
    if (!("provider" in bound.caller)) return undefined;
    const board = capabilityRegistry.board(bound.caller.provider);
    if (!board?.uses?.some((use) => use.id === bound.registration.id && use.version === bound.registration.version)
        || (bound.caller.kind === "board-service" && !board.canStartService)) {
        throw codedError("permission-denied", message);
    }
    return board;
}

class CapabilityRouter {
    private preferences: Record<string, string> = {};
    private readonly slots = new HandlerSlots();
    private readonly invocationContexts = new Map<string, MainCapabilityInvocationContext>();
    /** Lets a nested call that names `parentRequestId` inherit this call's lifetime and ancestry. */
    trackInvocation(context: MainCapabilityInvocationContext & { requestId: string }): () => void {
        this.invocationContexts.set(context.requestId, context);
        return () => { this.invocationContexts.delete(context.requestId); };
    }

    setPreferences(value: Record<string, string>): void {
        if (!value || typeof value !== "object" || Array.isArray(value) || Object.values(value).some((entry) => typeof entry !== "string")) {
            throw new Error("Invalid capability preferences.");
        }
        this.preferences = { ...value };
    }

    /** Build a trusted context, or inherit its lifecycle and ancestry from an active service call. */
    createInvocationContext(bound: BoundCapability, input: InvocationRequest = {}): CapabilityInvocation {
        // The bound caller, not the identity: a nested call inherits its parent's identity.
        const connectionOwned = bound.caller.kind === "board-page";
        if (input.parentRequestId) {
            const parent = this.invocationContexts.get(input.parentRequestId);
            if (!parent) throw codedError("cancelled", "The parent capability request is no longer active.");
            const owner = bound.caller.kind === "board-service"
                ? { kind: "service" as const, boardRoot: capabilityRegistry.board(bound.caller.provider)?.boardRoot ?? bound.caller.provider }
                : input.owner ? { kind: "window" as const, webContents: input.owner } : parent.owner;
            const caller = parent.owner.kind === "service"
                ? this.identityForServiceRoot(parent.owner.boardRoot)
                : parent.caller;
            return new CapabilityInvocation({ caller, owner, chain: parent.chain, depth: parent.depth,
                originatingWindowId: parent.originatingWindowId, requestId: parent.requestId,
                signal: input.signal, parentSignal: parent.signal, watchOwner: false, connectionOwned });
        }
        const target = input.owner ?? input.target;
        let owner: MainCapabilityInvocationContext["owner"];
        if (bound.caller.kind === "board-service") {
            owner = { kind: "service", boardRoot: capabilityRegistry.board(bound.caller.provider)?.boardRoot ?? bound.caller.provider };
        } else if (target) owner = { kind: "window", webContents: target };
        else if ("provider" in bound.caller) owner = { kind: "service", boardRoot: capabilityRegistry.board(bound.caller.provider)?.boardRoot ?? bound.caller.provider };
        else throw codedError("no-handler", "A target renderer is required.");
        return new CapabilityInvocation({ caller: this.callerIdentity(bound.caller), owner, chain: [], depth: 0,
            originatingWindowId: target ? BrowserWindow.fromWebContents(target)?.id : undefined,
            resume: input.resume, signal: input.signal, watchOwner: true, connectionOwned });
    }

    private callerIdentity(caller: CapabilityCaller): CapabilityCallerIdentity {
        if ("provider" in caller) {
            const board = capabilityRegistry.board(caller.provider);
            return { kind: caller.kind, id: board?.callerId ?? caller.provider, name: board?.boardName ?? "" };
        }
        return { kind: caller.kind, id: caller.kind === "agent" ? "agent" : "persephone", name: caller.kind === "agent" ? "agent" : "persephone" } as CapabilityCallerIdentity;
    }
    private identityForServiceRoot(boardRoot: string): CapabilityCallerIdentity {
        const provider = capabilityRegistry.snapshot().registrations.find((entry) => entry.origin === "board" && entry.provider === boardRootDigest(BoardRoot.from(boardRoot)))?.provider;
        const board = provider ? capabilityRegistry.board(provider) : undefined;
        return { kind: "board-service", id: board?.callerId ?? provider ?? boardRoot, name: board?.boardName ?? "" };
    }
    list(caller: CapabilityCaller): CapabilityRegistration[] {
        const board = "provider" in caller ? capabilityRegistry.board(caller.provider) : undefined;
        if ("provider" in caller && (!board || (caller.kind === "board-service" && !board.canStartService))) return [];
        return capabilityRegistry.snapshot().registrations.filter((entry) => {
            if (board && !board.uses?.some((use) => use.id === entry.id && use.version === entry.version)) return false;
            if (caller.kind === "agent" && !Object.values(entry.methods).some((method) => method.agent)) return false;
            return true;
        }).map((entry) => caller.kind === "agent" ? {
            ...entry, methods: Object.fromEntries(Object.entries(entry.methods).filter(([, method]) => method.agent)),
        } : entry);
    }
    providers(caller: CapabilityCaller, id: string): CapabilityRegistration[] { return this.list(caller).filter((entry) => entry.id === id); }
    resolve(caller: CapabilityCaller, id: string, options: CapabilityOptions = {}): BoundCapability | null {
        const visible = this.providers(caller, id).filter((entry) => !options.forOpen || entry.methods.open?.kind === "open");
        const wantedVersion = options.version ?? (options.forOpen ? undefined : 1);
        let candidates = visible.filter((entry) => (wantedVersion === undefined || entry.version === wantedVersion)
            && (!options.filter?.mime || !entry.accepts || entry.accepts.includes(options.filter.mime))
            && (!options.filter?.representation || !entry.representation || entry.representation === options.filter.representation));
        if (options.provider) {
            const keys = new Set(visible.filter((entry) => entry.provider === options.provider || entry.name === options.provider).map((entry) => entry.provider));
            if (keys.size !== 1) return null;
            candidates = candidates.filter((entry) => keys.has(entry.provider));
        } else {
            const preferred = candidates.filter((entry) => entry.provider === this.preferences[id]);
            if (preferred.length) candidates = preferred;
        }
        candidates.sort((a, b) => b.priority - a.priority || Number(b.origin === "platform") - Number(a.origin === "platform"));
        const selected = candidates[0];
        const registration = selected && capabilityRegistry.snapshot().registrations.find((entry) => entry.handlerKey === selected.handlerKey && entry.provider === selected.provider);
        return registration ? { caller, registration, ...(options.filter ? { filter: { ...options.filter } } : {}) } : null;
    }
    bindKey(caller: CapabilityCaller, key: CapabilityKey, filter?: CapabilityOptions["filter"]): BoundCapability | null {
        if (!key || typeof key !== "object") return null;
        const registration = capabilityRegistry.snapshot().registrations.find((entry) => entry.id === key.id && entry.version === key.version && entry.provider === key.provider && entry.handlerKey === key.handlerKey);
        if (!registration) return null;
        if (filter && (typeof filter !== "object" || Array.isArray(filter)
            || filter.mime !== undefined && typeof filter.mime !== "string"
            || filter.representation !== undefined && typeof filter.representation !== "string")) throw codedError("rejected", "Invalid capability filter.");
        if (filter?.mime && registration.accepts && !registration.accepts.includes(filter.mime)
            || filter?.representation && registration.representation && registration.representation !== filter.representation) return null;
        return { caller, registration, ...(filter ? { filter: { ...filter } } : {}) };
    }
    private authorize(bound: BoundCapability, method: string): CapabilityRegistration {
        if ((bound.registration.origin === "board" && !capabilityRegistry.board(bound.registration.provider))
            || ("provider" in bound.caller && !capabilityRegistry.board(bound.caller.provider))) {
            throw codedError("untrusted", "Board trust was revoked.");
        }
        assertCallerUses(bound);
        if (bound.caller.kind === "agent" && !bound.registration.methods[method]?.agent) {
            throw codedError("permission-denied", "Capability permission denied.");
        }
        const current = capabilityRegistry.snapshot().registrations.find((entry) => entry.provider === bound.registration.provider && entry.handlerKey === bound.registration.handlerKey);
        if (!current || JSON.stringify(current) !== JSON.stringify(bound.registration) || !current.methods[method]) throw codedError("no-handler", "Capability handler unavailable.");
        return current;
    }
    async invoke(bound: BoundCapability, method: string, args: unknown[], context: CapabilityCallContext): Promise<CapabilityJson | OpenedCapabilityChannel> {
        const registration = this.authorize(bound, method);
        const { kind } = registration.methods[method];
        if (kind === "channel") return this.invokeChannel(bound, registration, method, args, context);
        if (kind === "open") return this.invokeOpen(bound, registration, method, args, context);
        return this.invokeCall(bound, registration, method, args, context);
    }

    private async invokeCall(bound: BoundCapability, registration: CapabilityRegistration, method: string, args: unknown[], { invocation }: CapabilityCallContext): Promise<CapabilityJson> {
        const declaration = registration.methods[method];
        const backend = capabilityBackendRegistry.getBackend(registration.backend);
        if (declaration.kind !== "call" || !backend) throw codedError("no-handler");
        if (!Array.isArray(args)) throw codedError("rejected", "Arguments must be an array.");
        const jsonArgs = checkedJson(args) as CapabilityJson[];
        invocation.assertAncestry(registration.handlerKey);
        invocation.assertSlot(this.slots, registration.handlerKey);
        const deadlineAt = invocation.deadline(declaration.timeoutMs);
        invocation.assertLive();
        const reauthorize = (): void => { this.authorize(bound, method); };
        invocation.arm({ deadlineAt, reauthorize, releaseSlot: this.slots.take(registration.handlerKey) });
        try {
            const interrupted = invocation.interrupted();
            const operation = (async () => {
                invocation.watchServiceOwner();
                return backend.call({ bound, registration, method, args: jsonArgs, invocation, deadlineAt, reauthorize });
            })();
            return checkedJson(await invocation.race(operation, interrupted));
        } catch (error) { throw toCallError(error); }
        finally { invocation.dispose(); }
    }

    private async invokeOpen(bound: BoundCapability, registration: CapabilityRegistration, method: string, args: unknown[], context: CapabilityCallContext): Promise<CapabilityJson> {
        const { invocation } = context;
        const owner = invocation.ownerContents;
        if (!Array.isArray(args) || args.length !== 1) throw codedError("rejected");
        const unlimited = bound.caller.kind === "platform" && registration.origin === "platform";
        const payload = checkedJson(args[0], unlimited ? Infinity : undefined);
        const values = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : undefined;
        const representation = values?.representation ?? (registration.id === "content.view" ? undefined : bound.filter?.representation);
        const mime = typeof values?.mimeType === "string" ? values.mimeType : typeof values?.mime === "string" ? values.mime : bound.filter?.mime;
        if ((registration.id === "content.view" && (typeof representation !== "string" || !representation.trim()))
            || (typeof representation === "string" && registration.representation !== undefined && registration.representation !== representation)
            || (typeof mime === "string" && registration.accepts !== undefined && !registration.accepts.includes(mime))
            || (bound.filter?.representation && representation && bound.filter.representation !== representation)
            || (bound.filter?.mime && mime && bound.filter.mime !== mime) || registration.headless) throw codedError("no-handler");
        invocation.assertAncestry(registration.handlerKey);
        if (!unlimited) invocation.assertSlot(this.slots, registration.handlerKey);
        const callerTarget = context.target ?? owner
            ?? (invocation.originatingWindowId !== undefined ? openWindows.getRendererByWindowId(invocation.originatingWindowId) : undefined)
            ?? (bound.caller.kind === "board-service" ? openWindows.getLastFocusedNormalRenderer() : undefined);
        if (!callerTarget || !openWindows.readyWindowFor(callerTarget)) throw codedError("no-handler");
        const board = registration.origin === "board" ? capabilityRegistry.board(registration.provider) : undefined;
        if (registration.origin === "board" && !board) throw codedError("untrusted");
        const deadlineAt = invocation.deadline(context.deadlineMs ?? registration.methods[method].timeoutMs);
        invocation.assertLive(owner);
        // The hint selects a window only; the exact bound provider was authorized above and again before dispatch.
        const lease = context.linkHandler && bound.caller.kind === "platform" && owner
            && registration.origin === "board" && registration.boardRoot
            ? boardLinkWindowRouter.acquire(registration.boardRoot, callerTarget) : undefined;
        const target = lease?.target ?? callerTarget;
        const requestId = randomUUID();
        const dispatch: BoundOpenDispatch = {
            registration: { id: registration.id, version: registration.version, priority: registration.priority,
                handlerKey: registration.handlerKey, origin: registration.origin,
                ...(board ? { boardRoot: board.boardRoot, boardName: board.boardName } : {}),
                ...(registration.representation !== undefined ? { representation: registration.representation } : {}),
                ...(registration.alwaysOpensNewPage !== undefined ? { alwaysOpensNewPage: registration.alwaysOpensNewPage } : {}) },
            request: { requestId, id: registration.id, version: registration.version, payload, chain: [...invocation.chain], depth: invocation.depth, deadlineAt },
            ...(lease?.pageId ? { pageId: lease.pageId } : {}),
            ...(context.sourceSession !== undefined ? { sourceSession: context.sourceSession } : {}),
        };
        invocation.arm({ deadlineAt, reauthorize: () => { this.authorize(bound, method); },
            releaseSlot: this.slots.take(registration.handlerKey) });
        try {
            if (lease) invocation.own(lease.release);
            invocation.watchTarget(target);
            if (owner !== target) invocation.watchOwner(owner);
            invocation.cancelOnQuit();
            invocation.own(this.trackInvocation({ caller: invocation.caller, owner: invocation.owner, signal: invocation.signal,
                controller: invocation.controller, chain: [...invocation.chain, registration.handlerKey], depth: invocation.depth + 1,
                ...(invocation.originatingWindowId !== undefined ? { originatingWindowId: invocation.originatingWindowId } : {}),
                requestId, dispose: () => undefined }));
            invocation.watchServiceOwner();
            let outcome: CapabilityOutcome | undefined;
            try {
                this.authorize(bound, method);
                if (target !== callerTarget) openWindows.reveal(target);
                outcome = await requestRenderer("capabilityOpen", dispatch, { webContents: target }, RENDERER_REQUEST_NO_TIMEOUT, invocation.signal);
            } catch (error) { throw toOpenError(error); }
            return checkedJson({ ...(typeof outcome?.pageId === "string" ? { pageId: outcome.pageId } : {}), result: outcome?.result ?? null });
        } finally { invocation.dispose(); }
    }

    private async invokeChannel(bound: BoundCapability, registration: CapabilityRegistration, method: string, args: unknown[], context: CapabilityCallContext): Promise<OpenedCapabilityChannel> {
        const { invocation } = context;
        const owner = invocation.ownerContents;
        if (bound.caller.kind === "agent") throw codedError("permission-denied");
        const backend = capabilityBackendRegistry.getBackend(registration.backend);
        if (!backend || !Array.isArray(args) || args.length > 1) throw codedError("rejected");
        backend.checkChannelArguments?.(method, args);
        const argument = args.length ? checkedJson(args[0]) : {};
        if (!argument || typeof argument !== "object" || Array.isArray(argument) || Object.hasOwn(argument, "type")) throw codedError("rejected");
        invocation.assertAncestry(registration.handlerKey);
        const deadlineAt = invocation.deadline(registration.methods[method].timeoutMs);
        invocation.assertLive(owner);
        const reauthorize = (): void => { this.authorize(bound, method); };
        // The deadline covers establishment only; the other watches last until the channel closes.
        invocation.arm({ deadlineAt, reauthorize });
        try {
            invocation.watchOwner(owner);
            const channel = await invocation.race(backend.openChannel({ bound, registration, method,
                argument: argument as Record<string, unknown>, invocation, delivery: context.channelDelivery, reauthorize }));
            invocation.clearDeadline();
            channel.onClose(invocation.dispose);
            return channel;
        } catch (error) {
            invocation.dispose();
            throw toChannelError(error);
        }
    }
}
export const capabilityRouter = new CapabilityRouter();

/** Strip internal registration data before crossing a client boundary. */
export function publicCapabilityProvider(registration: CapabilityRegistration): CapabilityProvider {
    const { id, version, provider, handlerKey, name, origin, title, priority, accepts, representation, methods } = registration;
    return { id, version, provider, handlerKey, name, origin, priority, methods,
        ...(title !== undefined ? { title } : {}), ...(accepts !== undefined ? { accepts } : {}),
        ...(representation !== undefined ? { representation } : {}) };
}
