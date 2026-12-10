import { MAX_BUFFERED_PIPE_BYTES, MAX_BOARD_PIPE_CHUNK_BYTES } from "../shared/board-pipe-constants";
import { MAX_OUTSTANDING_REQUESTS_PER_SERVICE } from "../shared/capability-limits";
import { PROVIDER_OPERATION_POLICY } from "../shared/provider-operation-policy";
import { errMessage, isUint8Array } from "../shared/utils";
import type { ProviderOperation, ProviderResult } from "../ipc/module-service-channels";
import type { RendererLease, RendererLeaseManager } from "./renderer-lease";
import { isNamespacedProviderType, isRecord } from "./validation";
import type { TreeProviderDispatch } from "./tree-provider-dispatch";
import { isValidBoardTreePath } from "../shared/board/board-tree-path";
import { ProviderWriteSessions } from "./provider-write-sessions";
import { providerFailure } from "../ipc/provider-wire";
import { createProviderOperations, hasChunkWrite, type ProviderImplementation, type ValidatedProviderRequest } from "./provider-operations";

export interface ProviderDispatch {
    register(type: string, implementation: unknown): void;
    announceCapabilities(lease: RendererLease): void;
    handleRendererRequest(lease: RendererLease, message: unknown): void;
    closeLease(lease: RendererLease): Promise<void>;
}

export function createProviderDispatch(dependencies: {
    rendererLeases(): RendererLeaseManager;
    entryLoaded(): boolean;
    treeProviders: TreeProviderDispatch;
}): ProviderDispatch {
    const providers = new Map<string, ProviderImplementation>();
    const writeSessions = new ProviderWriteSessions();
    const operations = createProviderOperations({
        providers, writeSessions,
        treeProviders: dependencies.treeProviders,
        rendererLeases: dependencies.rendererLeases,
    });

function announceCapabilities(lease: RendererLease): void {
    if (!lease?.attached || !dependencies.entryLoaded() || !dependencies.rendererLeases().isCurrent(lease)) return;
    const types = new Set([...providers.keys(), ...dependencies.treeProviders.types()]);
    for (const type of types) {
        const implementation = providers.get(type);
        const tree = dependencies.treeProviders.capabilities(type);
        dependencies.rendererLeases().post(lease, {
            kind: "provider-capabilities",
            type,
            writable: implementation?.writable === true && typeof implementation.writeBinary === "function",
            rangeReadable: typeof implementation?.readRange === "function",
            chunkWritable: hasChunkWrite(implementation),
            treeRegistered: tree !== undefined,
            tree: tree ?? { mkdir: false, rename: false, delete: false },
        });
    }
}

function isProviderImplementation(value: unknown): value is ProviderImplementation {
    if (!isRecord(value) || typeof value.readBinary !== "function") return false;
    for (const method of ["writeBinary", "stat", "watch", "readRange", "status", "writeBegin", "writeChunk", "writeCommit", "writeAbort"] as const) {
        if (value[method] !== undefined && typeof value[method] !== "function") return false;
    }
    const chunkMethods = [value.writeBegin, value.writeChunk, value.writeCommit, value.writeAbort];
    if (chunkMethods.some(method => method !== undefined) && (chunkMethods.some(method => typeof method !== "function") || value.writable !== true || typeof value.writeBinary !== "function")) return false;
    return true;
}

function registerProvider(type: string, implementation: unknown): void {
    if (!isNamespacedProviderType(type)) {
        throw new Error("provider-registration-invalid-type");
    }
    if (!isProviderImplementation(implementation)) {
        throw new Error(`provider-registration-invalid-implementation:${type}`);
    }
    if (providers.has(type)) throw new Error(`provider-registration-duplicate:${type}`);
    providers.set(type, implementation);
    for (const lease of dependencies.rendererLeases().values()) announceCapabilities(lease);
}

function isProviderOperation(value: unknown): value is ProviderOperation {
    return typeof value === "string" && Object.hasOwn(PROVIDER_OPERATION_POLICY, value);
}

function isProviderRequest(message: unknown, validation: { message?: string }): message is ValidatedProviderRequest {
    if (!isRecord(message) || message.kind !== "provider") { validation.message = "Expected a provider request."; return false; }
    if (!isProviderOperation(message.operation)) { validation.message = "Unknown provider operation."; return false; }
    if (typeof message.type !== "string" || message.type.length === 0 || !isRecord(message.config)) {
        validation.message = "Malformed provider request."; return false;
    }
    if (["watchSubscribe", "watchUnsubscribe", "statusSubscribe", "statusUnsubscribe"].includes(message.operation)
        && (typeof message.subscriptionId !== "string" || message.subscriptionId.length === 0)) {
        validation.message = "Malformed provider subscription request."; return false;
    }
    if (message.treePath !== undefined) {
        if (message.operation !== "watchSubscribe" && message.operation !== "watchUnsubscribe") {
            validation.message = "treePath is only valid for tree watch subscriptions.";
            return false;
        }
        if (!isValidBoardTreePath(message.treePath)) {
            validation.message = "Malformed tree provider watch path.";
            return false;
        }
    }
    if (message.operation === "writeBinary"
        && (!isUint8Array(message.data) || message.data.byteLength > MAX_BUFFERED_PIPE_BYTES)) {
        validation.message = "Malformed or oversized provider payload."; return false;
    }
    if (["writeBegin", "writeChunk", "writeCommit", "writeAbort"].includes(message.operation)
        && (typeof message.writeId !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(message.writeId))) {
        validation.message = "Malformed provider write ID."; return false;
    }
    if (message.operation === "writeChunk"
        && (!isUint8Array(message.data) || message.data.byteLength > MAX_BOARD_PIPE_CHUNK_BYTES)) {
        validation.message = "Malformed or oversized provider write chunk."; return false;
    }
    if (["treeList", "treeStat", "treeMkdir", "treeRename", "treeDelete"].includes(message.operation)) {
        if (!isValidBoardTreePath(message.path)
            || (message.operation === "treeRename" && !isValidBoardTreePath(message.newPath))) {
            validation.message = "Malformed tree provider path.";
            return false;
        }
    }
    if (message.operation === "readRange") {
        const range = message.range;
        if (!isRecord(range)
            || typeof range.start !== "number" || !Number.isInteger(range.start) || range.start < 0
            || typeof range.end !== "number" || !Number.isInteger(range.end) || range.end < range.start
            || (range.end - range.start + 1) > MAX_BOARD_PIPE_CHUNK_BYTES) {
            validation.message = "Malformed or oversized provider range."; return false;
        }
    }
    return true;
}

function isContentReadOperation(operation: ProviderOperation): boolean {
    return PROVIDER_OPERATION_POLICY[operation].requestClass === "content-read";
}

function finishProviderRequest(lease: RendererLease, requestId: string, result: ProviderResult): void {
    const pending = lease.pending.get(requestId);
    if (!pending || !dependencies.rendererLeases().isCurrent(lease)) return;
    lease.pending.delete(requestId);
    if (pending.isContentRead) dependencies.rendererLeases().adjustContentReads(lease, -1);
    dependencies.rendererLeases().post(lease, { kind: "response", requestId, result });
}

function handleRendererRequest(lease: RendererLease, message: unknown): void {
    if (!lease.attached || !dependencies.rendererLeases().isCurrent(lease) || !isRecord(message) || message.kind !== "request") return;
    if (typeof message.requestId !== "string") return;
    const requestId = message.requestId;
    const request = message.message;
    const validation: { message?: string } = {};
    if (!isProviderRequest(request, validation)) {
        dependencies.rendererLeases().post(lease, {
            kind: "response",
            requestId,
            result: providerFailure("provider-invalid-result", validation.message ?? "Malformed provider request."),
        });
        return;
    }
    const isContentRead = isContentReadOperation(request.operation);
    if (!isContentRead) {
        let controlCount = 0;
        for (const pending of lease.pending.values()) {
            if (!pending.isContentRead) controlCount++;
        }
        if (controlCount >= MAX_OUTSTANDING_REQUESTS_PER_SERVICE) {
            dependencies.rendererLeases().post(lease, {
                kind: "response",
                requestId,
                error: { code: "service-busy", message: "The service has too many outstanding requests." },
            });
            return;
        }
    }
    const controller = new AbortController();
    lease.pending.set(requestId, {
        controller,
        operation: request.operation,
        isContentRead,
    });
    if (isContentRead) dependencies.rendererLeases().adjustContentReads(lease, 1);
    void operations.execute(lease, request, controller).then(
        (result: ProviderResult): void => finishProviderRequest(lease, requestId, result),
        (error: unknown): void => finishProviderRequest(
            lease,
            requestId,
            providerFailure("provider-failed", errMessage(error, "Provider operation failed.")),
        ),
    );
}


return { register: registerProvider, announceCapabilities, handleRendererRequest, closeLease: (lease: RendererLease) => writeSessions.closeLease(lease) };
}
