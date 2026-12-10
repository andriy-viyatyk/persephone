import type { BoardOpenTerminalRequest } from "../ipc/board-bridge/port-protocol";
import type { MainPortChannel } from "./main-port-channel";

export function createTerminalApi(deps: { mainPort: MainPortChannel }) {
    return { api: {
        openTerminal(request: BoardOpenTerminalRequest): Promise<void> {
            return deps.mainPort.rpc("openTerminal", request);
        },
    } };
}
