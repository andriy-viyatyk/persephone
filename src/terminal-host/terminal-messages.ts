import type { WireError } from "../shared/wire-error";

export type TerminalHostRequest =
    | { type: "initialize"; generation: number }
    | { type: "shells-request"; generation: number; requestId: string }
    | { type: "open-session"; generation: number; channelId: string; open: TerminalOpenOptions; packageDirectory: string; integrationDirectory: string }
    | { type: "close-session"; generation: number; channelId: string; reason: WireError }
    | { type: "shutdown"; generation: number };

export type TerminalHostResponse =
    | { type: "ready"; generation: number }
    | { type: "shells-response"; generation: number; requestId: string; result?: TerminalShells; error?: WireError }
    | { type: "session-closed"; generation: number; channelId: string }
    | { type: "host-error"; generation: number; error: WireError };

export interface TerminalOpenOptions {
    shell?: string;
    connection?: string;
    args?: string[];
    cwd?: string;
    env?: Record<string, string>;
    cols: number;
    rows: number;
    shellIntegration?: boolean;
}

export interface TerminalShells {
    shells: Array<{ id: string; label: string }>;
    defaultId: string;
}
