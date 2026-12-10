import type { BoardOpenTerminalRequest } from "../../../ipc/board-bridge/port-protocol";
import { BoardGrant } from "../../../shared/board/board-grant";
import { codedError } from "../../../shared/coded-error";
import { isWindows } from "../../../shared/platform";
import { boardTrustService } from "../../board-trust-service";
import { openTerminalAt } from "../../terminal-launcher";
import {
    validateStartupPlatform, validateTerminalArgv, validateTerminalCwd, validateTerminalShell, validateWindowsStartupCwd,
} from "../../terminal-startup-command";
import type { BoardBridgeConnection } from "../BoardBridgeConnection";
import { hostRequest } from "./context";
import { BoardRpcError, asBoardRpcError } from "./errors";
import type { BoardRpcSlice } from "./types";

function validateRequest(value: unknown): BoardOpenTerminalRequest {
    if (!value || typeof value !== "object" || Array.isArray(value)
        || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
        throw new BoardRpcError("invalid-argument", "Terminal request must be a plain object.");
    }
    const request = value as Record<string, unknown>;
    if (Object.keys(request).some((key) => !["cwd", "argv", "shell"].includes(key))) {
        throw new BoardRpcError("invalid-argument", "Terminal request accepts only cwd, argv, and shell.");
    }
    const cwd = validateTerminalCwd(request.cwd);
    const argv = validateTerminalArgv(request.argv);
    const shell = validateTerminalShell(request.shell);
    validateStartupPlatform(shell);
    if (isWindows && argv) validateWindowsStartupCwd(cwd);
    return { cwd, ...(argv ? { argv } : {}), ...(shell ? { shell } : {}) };
}

function requireExecutionGrant(entry: BoardBridgeConnection): void {
    if (!boardTrustService.getGrantFromSnapshot(entry.root)?.canLaunchPrograms()) {
        throw new BoardRpcError("permission-denied", BoardGrant.deny("execute or service").message);
    }
}

function requireLiveFrame(entry: BoardBridgeConnection, token: string): void {
    if (!entry.isCurrent() || entry.token !== token || entry.hostWebContents.isDestroyed()) {
        throw new BoardRpcError("cancelled", "The board frame was replaced or closed before the terminal could launch.");
    }
}

export function createTerminalHandlers() {
    const handlers = {
        openTerminal: {
            permission: "execute-or-service",
            liveFrameOnly: true,
            handle: async (entry, value): Promise<void> => {
                const request = validateRequest(value);
                const token = entry.token;
                const hostWebContents = entry.hostWebContents;
                let command: string;
                try {
                    command = await hostRequest(entry, "boardTerminalCommand", {});
                } catch (error: unknown) {
                    throw asBoardRpcError(error);
                }
                requireLiveFrame(entry, token);
                if (entry.hostWebContents !== hostWebContents) {
                    throw new BoardRpcError("cancelled", "The board host changed before the terminal could launch.");
                }
                requireExecutionGrant(entry);
                validateTerminalCwd(request.cwd);
                if (isWindows && request.argv) validateWindowsStartupCwd(request.cwd);
                try {
                    await openTerminalAt(request.cwd, command, request);
                } catch (error: unknown) {
                    if ((error as { code?: unknown } | null)?.code === "ENOENT") {
                        throw codedError("not-found", "The configured terminal or requested shell could not be started.");
                    }
                    throw asBoardRpcError(error);
                }
            },
        },
    } satisfies BoardRpcSlice<"openTerminal">;
    return handlers;
}
