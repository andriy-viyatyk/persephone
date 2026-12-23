import { registerBoardHostRpc } from "./boards/board-host-rpc";
import { registerBrowserSessionRpc } from "./browser-sessions/session-rpc";
import { registerBoardServiceSettingsRpc } from "./module-service/board-service-settings";
import { registerBoardServiceVarsRpc } from "./module-service/board-service-vars";
import { registerMcpCallRpc } from "./mcp/mcp-call-rpc";
import { rendererRpc } from "./renderer-rpc";
import { registerTerminalRpc } from "./terminal-rpc";
import { registerCapabilityOpenRpc } from "./capabilities/open-dispatch-server";

let initialized = false;

export function initRendererRpc(): void {
    if (initialized) return;
    initialized = true;
    registerMcpCallRpc(rendererRpc);
    registerBoardHostRpc(rendererRpc);
    registerBoardServiceSettingsRpc(rendererRpc);
    registerBoardServiceVarsRpc(rendererRpc);
    registerCapabilityOpenRpc(rendererRpc);
    registerBrowserSessionRpc(rendererRpc);
    registerTerminalRpc(rendererRpc);
    rendererRpc.init();
}

export function markRendererRpcReady(): void {
    rendererRpc.markReady();
}
