import type { MessagePortMain, ParentPort } from "electron";
import { toWireError } from "../shared/wire-error";
import type { TerminalHostRequest, TerminalHostResponse } from "./terminal-messages";
import { detectShells } from "./shells";
import { rejectAttach, startTerminalSession } from "./session";
import { SessionRegistry } from "./session-registry";

interface UtilityMessageEvent { data: unknown; ports?: MessagePortMain[] }
const parentPort: ParentPort | undefined = process.parentPort;
const registry = new SessionRegistry();
let generation = 0;

function post(message: TerminalHostResponse): void {
    parentPort?.postMessage(message);
}

/** The session port arrives in the transfer list; a MessagePortMain cannot travel in the message body. */
function messagePort(event: UtilityMessageEvent): MessagePortMain | undefined {
    const port = event.ports?.[0];
    return port && typeof port.postMessage === "function" && typeof port.close === "function" ? port : undefined;
}

function isSize(value: unknown): value is number {
    return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 65535;
}

if (!parentPort) {
    console.error("Persephone terminal host requires a parent port.");
    process.exit(1);
}

parentPort.on("message", (event: UtilityMessageEvent) => {
    const request = event.data as TerminalHostRequest;
    if (!request || typeof request !== "object") return;
    if (request.type === "initialize" && Number.isSafeInteger(request.generation)) {
        generation = request.generation;
        post({ type: "ready", generation });
        return;
    }
    if (request.generation !== generation) return;
    if (request.type === "shells-request") {
        void detectShells().then(({ result }) => post({ type: "shells-response", generation, requestId: request.requestId, result }),
            (error: unknown) => post({ type: "shells-response", generation, requestId: request.requestId, error: toWireError(error, "Unable to detect local shells.") }));
        return;
    }
    if (request.type === "open-session") {
        const port = messagePort(event);
        if (!port) { post({ type: "host-error", generation, channelId: request.channelId, error: { code: "invalid-message", message: "Terminal channel port was not transferred." } }); return; }
        startTerminalSession({
            channelId: request.channelId, port, options: request.open, ownerKey: request.ownerKey,
            packageDirectory: request.packageDirectory, integrationDirectory: request.integrationDirectory, registry,
            notifyClosed: (channelId) => post({ type: "session-closed", generation, channelId }),
            notifyDetached: (channelId) => post({ type: "session-detached", generation, channelId }),
        });
        return;
    }
    if (request.type === "attach-session") {
        const port = messagePort(event);
        if (!port) { post({ type: "host-error", generation, channelId: request.channelId, error: { code: "invalid-message", message: "Terminal channel port was not transferred." } }); return; }
        const { sessionId, cols, rows } = request.attach ?? {};
        if (typeof request.ownerKey !== "string" || !request.ownerKey || typeof sessionId !== "string" || !sessionId || !isSize(cols) || !isSize(rows)) {
            rejectAttach(port, "invalid-open", "Invalid terminal attach options.");
            return;
        }
        const session = registry.find(request.ownerKey, sessionId);
        if (!session) { rejectAttach(port, "no-session", "The terminal session is not available."); return; }
        void session.attach(port, request.channelId, { cols, rows }).catch(() => session.closeFromHost({ code: "handler-closed", message: "Terminal attach failed." }));
        return;
    }
    if (request.type === "sessions-request") {
        post({ type: "sessions-response", generation, requestId: request.requestId, result: { sessions: registry.list(request.ownerKey) } });
        return;
    }
    if (request.type === "release-owner") {
        registry.releaseOwner(request.ownerKey);
        return;
    }
    if (request.type === "close-session") {
        const session = registry.byChannel(request.channelId);
        if (session) session.closeFromHost(request.reason);
        else post({ type: "session-closed", generation, channelId: request.channelId });
        return;
    }
    if (request.type === "shutdown") {
        registry.closeAll({ code: "handler-closed", message: "Terminal service is shutting down." });
        setTimeout(() => process.exit(0), 50);
    }
});
