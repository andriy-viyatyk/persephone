import {
    PROVIDER_TREE_LINK_KINDS, PROVIDER_WIRE_ERROR_CODES,
    type ProviderOperation, type ProviderResult, type ProviderWireErrorCode,
} from "./module-service-channels";
import { isPlainRecord, isUint8Array } from "../shared/utils";

export type ProviderFailure = Extract<ProviderResult, { ok: false }>;

/** The one builder of a failed provider result (host side). */
export function providerFailure(code: ProviderWireErrorCode, message: string): ProviderFailure {
    return { kind: "provider-result", ok: false, error: { kind: "provider-error", code, message } };
}
/** The success member(s) of ProviderResult for operation(s) Op. */
export type ProviderSuccess<Op extends ProviderOperation = ProviderOperation> =
    Extract<ProviderResult, { ok: true }> extends infer R
        ? R extends { operation: infer O } ? ([Extract<O, Op>] extends [never] ? never : R) : never
        : never;

export interface ProviderResultRequest<Op extends ProviderOperation> { operation: Op; writeId?: string }

type Check = (value: Record<string, unknown>, request: ProviderResultRequest<ProviderOperation>) => boolean;

const isSafeSize = (v: unknown): boolean => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isFiniteSize = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v) && v >= 0; // content stat
const isOptional = (v: unknown, test: (x: unknown) => boolean): boolean => v === undefined || test(v);
const isString = (v: unknown): boolean => typeof v === "string";

/** Basic types only; name/path/href RULES stay host-only. */
function isTreeItem(item: unknown): boolean {
    return isPlainRecord(item) && isString(item.name) && isString(item.path) && isString(item.href)
        && typeof item.isDirectory === "boolean"
        && isOptional(item.size, isSafeSize) && isOptional(item.mtime, isString);
}

function isTreeStat(stat: unknown): boolean {
    return isPlainRecord(stat) && typeof stat.exists === "boolean" && typeof stat.isDirectory === "boolean"
        && isOptional(stat.linkKind, (v) => (PROVIDER_TREE_LINK_KINDS as readonly unknown[]).includes(v))
        && isOptional(stat.href, isString)
        && isOptional(stat.deleteMode, (v) => v === "recursive" || v === "empty-only")
        && isOptional(stat.size, isSafeSize) && isOptional(stat.mtime, isString);
}

const hasBytes: Check = (v) => isUint8Array(v.data);
const echoesWriteId: Check = (v, r) => typeof v.writeId === "string" && v.writeId === r.writeId;
const noPayload: Check = () => true;

const SUCCESS_CHECKS: Record<ProviderOperation, Check> = {
    readBinary: hasBytes, readRange: hasBytes,
    writeBinary: noPayload,
    writeBegin: echoesWriteId, writeChunk: echoesWriteId, writeCommit: echoesWriteId, writeAbort: echoesWriteId,
    stat: (v) => isPlainRecord(v.stat) && typeof v.stat.exists === "boolean"
        && isOptional(v.stat.size, isFiniteSize) && isOptional(v.stat.mtime, isString),
    watchSubscribe: noPayload, watchUnsubscribe: noPayload, statusSubscribe: noPayload, statusUnsubscribe: noPayload,
    treeList: (v) => Array.isArray(v.items) && v.items.every(isTreeItem) && typeof v.truncated === "boolean"
        && isOptional(v.readOnly, (x) => typeof x === "boolean"),
    treeStat: (v) => isTreeStat(v.stat),
    treeMkdir: noPayload, treeRename: noPayload, treeDelete: noPayload,
};

function isWireError(error: unknown): boolean {
    return isPlainRecord(error) && error.kind === "provider-error" && isString(error.message)
        && (PROVIDER_WIRE_ERROR_CODES as readonly unknown[]).includes(error.code);
}

/**
 * The single renderer-side check of a provider wire result. Host `copyTreeItems`/`copyTreeStat` keep the strict
 * copy-out (limits, path and href rules); this checks the envelope, the operation echo and the result shape.
 * @returns the typed success, the typed failure, or undefined when the value is malformed.
 */
export function parseProviderResult<Op extends ProviderOperation>(
    request: ProviderResultRequest<Op>,
    value: unknown,
): ProviderSuccess<Op> | ProviderFailure | undefined {
    if (!isPlainRecord(value) || value.kind !== "provider-result" || typeof value.ok !== "boolean") return undefined;
    if (value.ok === false) return isWireError(value.error) ? (value as unknown as ProviderFailure) : undefined;
    if (value.operation !== request.operation) return undefined;
    return SUCCESS_CHECKS[request.operation](value, request) ? (value as unknown as ProviderSuccess<Op>) : undefined;
}
