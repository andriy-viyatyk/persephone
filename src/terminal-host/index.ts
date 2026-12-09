import type { MessagePortMain, ParentPort } from "electron";
import { serviceChannelCloseFrame } from "../shared/service-channel";
import { toWireError } from "../shared/wire-error";
import type { TerminalHostRequest, TerminalHostResponse } from "./terminal-messages";
import { detectShells } from "./shells";
import { openTerminalSession } from "./session";

interface UtilityMessageEvent { data: unknown; ports?: MessagePortMain[] }
const parentPort: ParentPort | undefined = process.parentPort;
const sessions = new Map<string, MessagePortMain>();
let generation = 0;

function post(message: TerminalHostResponse): void {
    parentPort?.postMessage(message);
}

/** The session port arrives in the transfer list; a MessagePortMain cannot travel in the message body. */
function messagePort(event: UtilityMessageEvent): MessagePortMain | undefined {
    const port = event.ports?.[0];
    return port && typeof port.postMessage === "function" && typeof port.close === "function" ? port : undefined;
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
        if (!port) { post({ type: "host-error", generation, error: { code: "invalid-message", message: "Terminal channel port was not transferred." } }); return; }
        sessions.set(request.channelId, port);
        void openTerminalSession(request.channelId, port, request.open, request.packageDirectory, request.integrationDirectory, () => {
            sessions.delete(request.channelId);
            post({ type: "session-closed", generation, channelId: request.channelId });
        });
        return;
    }
    if (request.type === "close-session") {
        const port = sessions.get(request.channelId);
        if (port) {
            try { port.postMessage(serviceChannelCloseFrame(request.reason)); } catch { /* Already closed. */ }
            sessions.delete(request.channelId);
            try { port.close(); } catch { /* Already closed. */ }
        }
        else post({ type: "session-closed", generation, channelId: request.channelId });
        return;
    }
    if (request.type === "shutdown") {
        for (const [channelId, port] of sessions) {
            try { port.postMessage(serviceChannelCloseFrame({ code: "handler-closed", message: "Terminal service is shutting down." })); } catch { /* Already closed. */ }
            try { port.close(); } catch { /* Already closed. */ }
            post({ type: "session-closed", generation, channelId });
        }
        sessions.clear();
        setTimeout(() => process.exit(0), 50);
    }
});
