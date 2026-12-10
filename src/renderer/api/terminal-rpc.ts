import type { RendererRpcServer } from "./renderer-rpc";
import { resolveTerminalCommand } from "./terminal";

export function registerTerminalRpc(server: RendererRpcServer): void {
    server.register("boardTerminalCommand", () => resolveTerminalCommand());
}
