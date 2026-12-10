import { MAX_BUFFERED_PIPE_BYTES } from "../shared/board-pipe-constants";
import { isUint8Array } from "../shared/utils";
import type { ProviderOperation, ProviderRequest, ProviderResult, ProviderWireStat, TreeProviderOperation, TreeProviderRequest } from "../ipc/module-service-channels";
import { providerFailure } from "../ipc/provider-wire";
import type { RendererLease, RendererLeaseManager } from "./renderer-lease";
import type { TreeProviderDispatch } from "./tree-provider-dispatch";
import { isRecord } from "./validation";
import { ProviderWriteSessions, type ProviderWriteImplementation } from "./provider-write-sessions";
import { providerWatchKey, subscribeProviderWatch, unsubscribeProviderSubscription } from "./provider-watch-subscriptions";
import { subscribeProviderStatus } from "./provider-status-subscriptions";

export interface ProviderImplementation {
    readBinary(config: Record<string, unknown>, context: { signal: AbortSignal }): Promise<unknown> | unknown;
    readRange?(config: Record<string, unknown>, range: { start: number; end: number } | undefined, context: { signal: AbortSignal }): Promise<unknown> | unknown;
    writeBinary?(config: Record<string, unknown>, data: Uint8Array): Promise<unknown> | unknown;
    writeBegin?(config: Record<string, unknown>, context: { signal: AbortSignal }): Promise<unknown> | unknown;
    writeChunk?(handle: unknown, data: Uint8Array, context: { signal: AbortSignal }): Promise<unknown> | unknown;
    writeCommit?(handle: unknown, context: { signal: AbortSignal }): Promise<unknown> | unknown;
    writeAbort?(handle: unknown): Promise<unknown> | unknown;
    stat?(config: Record<string, unknown>, context: { signal: AbortSignal }): Promise<unknown> | unknown;
    watch?(config: Record<string, unknown>, listener: (event: unknown) => void): (() => void) | { dispose(): void };
    status?(config: Record<string, unknown>, listener: (status: unknown) => void): (() => void) | { dispose(): void };
    writable?: boolean;
}

export type ValidatedProviderRequest = ProviderRequest & (
    | { operation: "readBinary" | "stat" }
    | { operation: "readRange"; range: { start: number; end: number } }
    | { operation: "writeBinary"; data: Uint8Array }
    | { operation: "writeBegin" | "writeAbort" | "writeCommit"; writeId: string }
    | { operation: "writeChunk"; writeId: string; data: Uint8Array }
    | { operation: "treeList" | "treeStat" | "treeMkdir" | "treeDelete"; path: string }
    | { operation: "treeRename"; path: string; newPath: string }
    | { operation: "watchSubscribe" | "watchUnsubscribe" | "statusSubscribe" | "statusUnsubscribe"; subscriptionId: string; treePath?: string }
);

export function hasChunkWrite(implementation: ProviderImplementation | undefined): boolean {
    return Boolean(implementation && typeof implementation.writeBegin === "function"
        && typeof implementation.writeChunk === "function" && typeof implementation.writeCommit === "function"
        && typeof implementation.writeAbort === "function" && implementation.writable === true);
}

function validStat(stat: unknown): stat is ProviderWireStat {
    return isRecord(stat)
        && typeof stat.exists === "boolean"
        && (stat.size === undefined || (typeof stat.size === "number"
            && Number.isFinite(stat.size) && stat.size >= 0))
        && (stat.mtime === undefined || typeof stat.mtime === "string");
}

function copyBytes(value: Uint8Array): Uint8Array {
    const result = new Uint8Array(value.byteLength);
    result.set(value);
    return result;
}

/** Members of the request union that carry operation K (a member may list several operations, so K must fit inside it). */
type RequestFor<K extends ProviderOperation> = ValidatedProviderRequest extends infer Member
    ? Member extends { operation: infer Operations } ? (K extends Operations ? Member & { operation: K } : never) : never
    : never;

interface OperationContext<K extends ProviderOperation> {
    lease: RendererLease;
    request: RequestFor<K>;
    signal: AbortSignal;
}
type OperationHandler<K extends ProviderOperation> = (context: OperationContext<K>) => ProviderResult | Promise<ProviderResult>;
/** One handler per operation. A mapped type, so adding an operation to ProviderOperation fails compilation here. */
type OperationTable = { readonly [K in ProviderOperation]: OperationHandler<K> };

export interface ProviderOperations {
    execute(lease: RendererLease, request: ValidatedProviderRequest, controller: AbortController): Promise<ProviderResult>;
}

export function createProviderOperations(dependencies: {
    providers: ReadonlyMap<string, ProviderImplementation>;
    writeSessions: ProviderWriteSessions;
    treeProviders: TreeProviderDispatch;
    rendererLeases(): RendererLeaseManager;
}): ProviderOperations {
    const { providers, writeSessions, treeProviders } = dependencies;
    const isLeaseCurrent = (lease: RendererLease): boolean => dependencies.rendererLeases().isCurrent(lease) && lease.attached;
    const postWatchEvent = (lease: RendererLease, subscriptionId: string) => (event: unknown): void => {
        dependencies.rendererLeases().post(lease, {
            kind: "provider-event",
            subscriptionId,
            event: typeof event === "string" ? event : String(event),
        });
    };

    /** Content operations: `provider-not-registered` is checked before anything else. */
    function content<K extends ProviderOperation>(
        run: (context: OperationContext<K>, implementation: ProviderImplementation) => ProviderResult | Promise<ProviderResult>,
    ): OperationHandler<K> {
        return (context) => {
            const implementation = providers.get(context.request.type);
            if (!implementation) return providerFailure("provider-not-registered", `Provider "${context.request.type}" is not registered.`);
            return run(context, implementation);
        };
    }

    /** Subscription operations: registered check first, then the subscription-ID guard. */
    function subscription<K extends "watchSubscribe" | "watchUnsubscribe" | "statusSubscribe" | "statusUnsubscribe">(
        run: (context: OperationContext<K>, implementation: ProviderImplementation, subscriptionId: string, key: string) => ProviderResult,
    ): OperationHandler<K> {
        return content<K>((context, implementation) => {
            const subscriptionId = context.request.subscriptionId;
            if (typeof subscriptionId !== "string") {
                return providerFailure("provider-failed", "Provider subscription request is missing its subscription ID.");
            }
            return run(context, implementation, subscriptionId, providerWatchKey(context.request.type, subscriptionId));
        });
    }

    const tree = (context: OperationContext<TreeProviderOperation>): Promise<ProviderResult> =>
        treeProviders.execute(context.request as TreeProviderRequest, context.signal);

    const table: OperationTable = {
        readBinary: content(async ({ request, signal }, implementation) => {
            // The renderer owns provider-operation deadlines. `signal` is offered so a cooperative implementation can
            // stop real work early; nothing on the release path depends on it being honored.
            const data = await Promise.resolve(implementation.readBinary(request.config, { signal }));
            if (!isUint8Array(data)) return providerFailure("provider-invalid-result", "readBinary() must return a Uint8Array.");
            if (data.byteLength > MAX_BUFFERED_PIPE_BYTES) {
                return providerFailure("provider-payload-too-large", "readBinary() exceeded the buffered payload limit.");
            }
            return { kind: "provider-result", operation: "readBinary", ok: true, data: copyBytes(data) };
        }),
        readRange: content(async ({ request, signal }, implementation) => {
            if (typeof implementation.readRange !== "function") {
                return providerFailure("provider-range-unsupported", `Provider "${request.type}" does not support ranged reads.`);
            }
            const data = await Promise.resolve(implementation.readRange(request.config, request.range, { signal }));
            if (!isUint8Array(data)) return providerFailure("provider-invalid-result", "readRange() must return a Uint8Array.");
            const requestedLength = request.range.end - request.range.start + 1;
            if (data.byteLength > requestedLength) {
                return providerFailure("provider-payload-too-large", "readRange() exceeded the requested range.");
            }
            return { kind: "provider-result", operation: "readRange", ok: true, data: copyBytes(data) };
        }),
        writeBinary: content(async ({ request }, implementation) => {
            if (typeof implementation.writeBinary !== "function" || implementation.writable !== true) {
                return providerFailure("provider-read-only", `Provider "${request.type}" is read-only.`);
            }
            await Promise.resolve(implementation.writeBinary(request.config, copyBytes(request.data)));
            return { kind: "provider-result", operation: "writeBinary", ok: true };
        }),
        writeBegin: content(async ({ lease, request, signal }, implementation) => {
            if (!hasChunkWrite(implementation) || implementation.writable !== true) {
                return providerFailure("provider-read-only", `Provider "${request.type}" does not support chunked writes.`);
            }
            await writeSessions.begin(lease, request.writeId, request.type, request.config,
                implementation as ProviderWriteImplementation, signal);
            return { kind: "provider-result", operation: "writeBegin", ok: true, writeId: request.writeId };
        }),
        writeChunk: content(async ({ lease, request, signal }) => {
            await writeSessions.chunk(lease, request.writeId, request.type, copyBytes(request.data), signal);
            return { kind: "provider-result", operation: "writeChunk", ok: true, writeId: request.writeId };
        }),
        writeCommit: content(async ({ lease, request, signal }) => {
            await writeSessions.commit(lease, request.writeId, request.type, signal);
            return { kind: "provider-result", operation: "writeCommit", ok: true, writeId: request.writeId };
        }),
        writeAbort: content(async ({ lease, request }) => {
            await writeSessions.abort(lease, request.writeId, request.type);
            return { kind: "provider-result", operation: "writeAbort", ok: true, writeId: request.writeId };
        }),
        stat: content(async ({ request, signal }, implementation) => {
            if (typeof implementation.stat !== "function") {
                return { kind: "provider-result", operation: "stat", ok: true, stat: { exists: true } };
            }
            // Content stat remains a control request with no deadline by policy.
            const stat = await Promise.resolve(implementation.stat(request.config, { signal }));
            if (!validStat(stat)) return providerFailure("provider-invalid-result", "stat() returned malformed metadata.");
            return { kind: "provider-result", operation: "stat", ok: true, stat };
        }),
        statusSubscribe: subscription(({ lease, request }, implementation, subscriptionId, key) => {
            const status = implementation.status;
            if (typeof status !== "function") return { kind: "provider-result", operation: "statusSubscribe", ok: true };
            return subscribeProviderStatus(
                lease, key,
                () => isLeaseCurrent(lease),
                (value) => dependencies.rendererLeases().post(lease, { kind: "provider-status-event", subscriptionId, status: value }),
                (emit) => status.call(implementation, request.config, emit),
            );
        }),
        statusUnsubscribe: subscription(({ lease }, _implementation, _subscriptionId, key) =>
            unsubscribeProviderSubscription(lease, key, "statusUnsubscribe", "status")),
        watchUnsubscribe: subscription(({ lease }, _implementation, _subscriptionId, key) =>
            unsubscribeProviderSubscription(lease, key, "watchUnsubscribe", "watch")),
        watchSubscribe: subscription(({ lease, request }, implementation, subscriptionId, key) => {
            const watch = implementation.watch;
            if (typeof watch !== "function") {
                return providerFailure("provider-failed", `Provider "${request.type}" does not support watch().`);
            }
            return subscribeProviderWatch(
                lease, key, subscriptionId,
                () => isLeaseCurrent(lease),
                postWatchEvent(lease, subscriptionId),
                (onChange) => watch.call(implementation, request.config, onChange),
            );
        }),
        treeList: tree, treeStat: tree, treeMkdir: tree, treeRename: tree, treeDelete: tree,
    };

    /** Tree-folder watch route (`treePath` set): registered with the tree dispatcher, not the content providers. */
    function executeTreeWatch(lease: RendererLease, request: ValidatedProviderRequest, treePath: string): ProviderResult {
        const subscriptionId = request.subscriptionId;
        if (typeof subscriptionId !== "string") {
            return providerFailure("provider-failed", "Tree watch request is missing its subscription ID.");
        }
        const key = providerWatchKey(request.type, subscriptionId, treePath);
        if (request.operation === "watchUnsubscribe") return unsubscribeProviderSubscription(lease, key, "watchUnsubscribe", "watch");
        return subscribeProviderWatch(
            lease, key, subscriptionId,
            () => isLeaseCurrent(lease),
            postWatchEvent(lease, subscriptionId),
            (onChange) => treeProviders.watch(request.type, request.config, treePath, onChange),
        );
    }

    async function execute(lease: RendererLease, request: ValidatedProviderRequest, controller: AbortController): Promise<ProviderResult> {
        if (request.treePath !== undefined) return executeTreeWatch(lease, request, request.treePath);
        // `table[request.operation]` is a union of handlers; the key and the request narrow together, which TS cannot express.
        const handler = table[request.operation] as OperationHandler<ProviderOperation>;
        return handler({ lease, request, signal: controller.signal });
    }
    return { execute };
}
