/**
 * Main-process host for script worker threads.
 *
 * The renderer cannot use Node.js worker_threads (Electron limitation).
 * Instead, the renderer sends IPC requests here, and we spawn worker_threads
 * in the main process where they are fully supported.
 *
 * Protocol:
 *   Renderer → Main:  WorkerChannel.start   { id, fnString, data, hasProxy }
 *   Renderer → Main:  WorkerChannel.proxyResult  { id, callId, value?, error? }
 *   Main → Renderer:  WorkerChannel.result   { id, value }
 *   Main → Renderer:  WorkerChannel.error    { id, message, stack? }
 *   Main → Renderer:  WorkerChannel.proxyCall { id, callId, path, args, read? }   (read: take the value)
 *   Main → Renderer:  WorkerChannel.proxySet  { id, path, value }
 *
 * A worker that exits without a result is an error. A worker is terminated when the window that
 * started it is closed or reloaded.
 */
import { IpcMainEvent } from "electron";
import { Worker } from "worker_threads";
import { WorkerChannel } from "../../ipc/worker-channels";
import { onWebContentsGone } from "../ipc/webcontents-lifetime";

// Worker → Host message discriminator (see protocol comment above).
type WorkerHostMessage =
    | { type: "result"; value: unknown }
    | { type: "error"; message: string; stack?: string }
    | { type: "proxy-call"; id: string; path: string[]; args: unknown[]; read?: boolean }
    | { type: "proxy-set"; path: string[]; value: unknown };

/** Inline worker code — runs in a worker_thread with full Node.js access. */
const WORKER_CODE = `
const { parentPort } = require("worker_threads");

// ── Sucrase helpers ──
// Transpiled scripts use these for ?. and ?? operators.

function _optionalChain(ops) {
    let lastAccessLHS = undefined;
    let value = ops[0];
    let i = 1;
    while (i < ops.length) {
        const op = ops[i];
        const fn = ops[i + 1];
        i += 2;
        if ((op === "optionalAccess" || op === "optionalCall") && value == null) return undefined;
        if (op === "access" || op === "optionalAccess") { lastAccessLHS = value; value = fn(value); }
        else if (op === "call" || op === "optionalCall") {
            value = fn((...args) => value.call(lastAccessLHS, ...args));
            lastAccessLHS = undefined;
        }
    }
    return value;
}
async function _asyncOptionalChain(ops) {
    let lastAccessLHS = undefined;
    let value = ops[0];
    let i = 1;
    while (i < ops.length) {
        const op = ops[i];
        const fn = ops[i + 1];
        i += 2;
        if ((op === "optionalAccess" || op === "optionalCall") && value == null) return undefined;
        if (op === "access" || op === "optionalAccess") { lastAccessLHS = value; value = await fn(value); }
        else if (op === "call" || op === "optionalCall") {
            value = await fn((...args) => value.call(lastAccessLHS, ...args));
            lastAccessLHS = undefined;
        }
    }
    return value;
}
function _nullishCoalesce(lhs, rhsFn) { return lhs != null ? lhs : rhsFn(); }
async function _asyncNullishCoalesce(lhs, rhsFn) { return lhs != null ? lhs : await rhsFn(); }
function _optionalChainDelete(ops) { const r = _optionalChain(ops); return r == null ? true : r; }
async function _asyncOptionalChainDelete(ops) { const r = await _asyncOptionalChain(ops); return r == null ? true : r; }

globalThis._optionalChain = _optionalChain;
globalThis._asyncOptionalChain = _asyncOptionalChain;
globalThis._nullishCoalesce = _nullishCoalesce;
globalThis._asyncNullishCoalesce = _asyncNullishCoalesce;
globalThis._optionalChainDelete = _optionalChainDelete;
globalThis._asyncOptionalChainDelete = _asyncOptionalChainDelete;

// ── Proxy factory ──

const pendingCalls = new Map();
let nextCallId = 1;

function send(message) {
    const id = nextCallId++;
    return new Promise((resolve, reject) => {
        parentPort.postMessage({ type: "proxy-call", id, ...message });
        pendingCalls.set(id, { resolve, reject });
    });
}

function createProxy(path) {
    return new Proxy(function(){}, {
        get(_, prop) {
            if (typeof prop === "symbol") return undefined;
            // Awaiting a path reads its value. The root is not a thenable, so "await proxy" gives the proxy.
            if (prop === "then") {
                if (path.length === 0) return undefined;
                return (onFulfilled, onRejected) => send({ path, args: [], read: true }).then(onFulfilled, onRejected);
            }
            return createProxy([...path, prop]);
        },
        set(_, prop, value) {
            parentPort.postMessage({ type: "proxy-set", path: [...path, prop], value });
            return true;
        },
        apply(_, __, args) {
            return send({ path, args });
        },
    });
}

// ── Message handler ──

parentPort.on("message", async (msg) => {
    if (msg.type === "execute") {
        try {
            const fn = new Function("return " + msg.fnString)();
            const proxy = msg.hasProxy ? createProxy([]) : undefined;
            const result = await fn(msg.data, proxy);
            parentPort.postMessage({ type: "result", value: result });
        } catch (e) {
            parentPort.postMessage({
                type: "error",
                // NOTE: inside WORKER_CODE — this string is the worker's own source and
                // has no access to host imports, so it cannot use errMessage.
                message: e instanceof Error ? e.message : String(e),
                stack: e instanceof Error ? e.stack : undefined,
            });
        }
    } else if (msg.type === "proxy-result") {
        const pending = pendingCalls.get(msg.id);
        if (pending) {
            pendingCalls.delete(msg.id);
            if (msg.error !== undefined) pending.reject(new Error(msg.error));
            else pending.resolve(msg.value);
        }
    }
});
`;

/** Active workers keyed by request id. */
const activeWorkers = new Map<string, Worker>();

export function start(event: IpcMainEvent, msg: {
    id: string;
    fnString: string;
    data: unknown;
    hasProxy: boolean;
}): void {
    const worker = new Worker(WORKER_CODE, { eval: true });
    activeWorkers.set(msg.id, worker);

    let settled = false;
    let stopWatching = (): void => {};
    const cleanup = () => {
        settled = true;
        stopWatching();
        activeWorkers.delete(msg.id);
        void worker.terminate();
    };
    // The window that asked is gone or reloaded: nobody can receive a result.
    stopWatching = onWebContentsGone(event.sender, cleanup);
    const fail = (message: string, stack?: string) => {
        cleanup();
        try {
            event.sender.send(WorkerChannel.error, { id: msg.id, message, stack });
        } catch {
            // Sender may have been destroyed
        }
    };

    worker.on("message", (workerMsg: WorkerHostMessage) => {
        if (settled) return;
        try {
            if (workerMsg.type === "result") {
                cleanup();
                event.sender.send(WorkerChannel.result, {
                    id: msg.id,
                    value: workerMsg.value,
                });
            } else if (workerMsg.type === "error") {
                cleanup();
                event.sender.send(WorkerChannel.error, {
                    id: msg.id,
                    message: workerMsg.message,
                    stack: workerMsg.stack,
                });
            } else if (workerMsg.type === "proxy-call") {
                // Forward proxy call from worker to renderer
                event.sender.send(WorkerChannel.proxyCall, {
                    id: msg.id,
                    callId: workerMsg.id,
                    path: workerMsg.path,
                    args: workerMsg.args,
                    read: workerMsg.read,
                });
            } else if (workerMsg.type === "proxy-set") {
                // Forward proxy set from worker to renderer
                event.sender.send(WorkerChannel.proxySet, {
                    id: msg.id,
                    path: workerMsg.path,
                    value: workerMsg.value,
                });
            }
        } catch {
            // Sender may have been destroyed (window closed)
            cleanup();
        }
    });

    worker.on("error", (err: Error) => {
        if (!settled) fail(err.message, err.stack);
    });

    // process.exit() in the worker sends neither a result nor an error. Node delivers the messages
    // posted before the exit first, so a normal result has settled by now.
    worker.on("exit", (code: number) => {
        if (!settled) fail(`The worker exited (code ${code}) before it returned a result.`);
    });

    // Start execution
    worker.postMessage({
        type: "execute",
        fnString: msg.fnString,
        data: msg.data,
        hasProxy: msg.hasProxy,
    });
}

export function acceptProxyResult(msg: {
    id: string;
    callId: number;
    value?: unknown;
    error?: string;
}): void {
    const worker = activeWorkers.get(msg.id);
    if (worker) {
        worker.postMessage({
            type: "proxy-result",
            id: msg.callId,
            value: msg.value,
            error: msg.error,
        });
    }
}
