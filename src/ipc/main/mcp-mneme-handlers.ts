import { IpcMainEvent } from "electron";
import { setWindowsSsoEnabled } from "../../main/os/windows-sso";
import { getPrivateMcpClientCount } from "../../main/mcp/private-session-endpoints";
import { isMcpHttpServerRunning, getMcpUrl, getMcpClientCount } from "../../main/mcp/mcp-http-server";
import { setMnemeEnabled, restartMneme, getMnemeStatus } from "../../main/processes/mneme-service";
import { setMainScriptsEnabled as updateMainScriptsEnabled } from "../../main/mcp/ai-vision/main-script-gate";
import type { McpMnemeApi } from "../contracts/mcp-mneme";
import { bindDomain } from "./endpoint-registry";
import { applyTestModeMcp } from "../../main/test-mode/mcp";

export function initMcpMnemeHandlers(): void {
    bindDomain<McpMnemeApi>({
        setMcpEnabled: async (_event: IpcMainEvent, enabled: boolean, port?: number) => applyTestModeMcp(enabled, port),
        setMainScriptsEnabled: async (_event: IpcMainEvent, enabled: boolean) => updateMainScriptsEnabled(enabled),
        setWindowsSsoEnabled: async (_event: IpcMainEvent, enabled: boolean) => setWindowsSsoEnabled(enabled),
        getMcpStatus: async () => ({
            running: isMcpHttpServerRunning(),
            url: getMcpUrl(),
            clientCount: getMcpClientCount(),
            inAppAgentCount: getPrivateMcpClientCount(),
        }),
        setMnemeEnabled: async (_event: IpcMainEvent, enabled: boolean, port?: number) =>
            setMnemeEnabled(enabled, port),
        restartMneme: async (_event: IpcMainEvent, port?: number) => restartMneme(port),
        getMnemeStatus: async () => getMnemeStatus()
    });
}

