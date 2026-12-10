import type { WireError } from "../shared/wire-error";

export type TerminalHostRequest =
    | { type: "initialize"; generation: number }
    | { type: "shells-request"; generation: number; requestId: string }
    /** `ownerKey` is present only for a resumable open: the session then outlives its channel. */
    | { type: "open-session"; generation: number; channelId: string; open: TerminalOpenOptions; packageDirectory: string; integrationDirectory: string; ownerKey?: string }
    /** The new consumer port is in the transfer list. */
    | { type: "attach-session"; generation: number; channelId: string; attach: TerminalAttachOptions; ownerKey: string }
    | { type: "sessions-request"; generation: number; requestId: string; ownerKey: string }
    | { type: "release-owner"; generation: number; ownerKey: string }
    | { type: "close-session"; generation: number; channelId: string; reason: WireError }
    | { type: "shutdown"; generation: number };

export type TerminalHostResponse =
    | { type: "ready"; generation: number }
    | { type: "shells-response"; generation: number; requestId: string; result?: TerminalShells; error?: WireError }
    | { type: "sessions-response"; generation: number; requestId: string; result?: { sessions: TerminalSessionSummary[] }; error?: WireError }
    | { type: "session-closed"; generation: number; channelId: string }
    /** The channel ended but the session lives on (detach or take-over). */
    | { type: "session-detached"; generation: number; channelId: string }
    /** The host could not act on a request for this channel (for example the session port was not transferred). */
    | { type: "host-error"; generation: number; channelId: string; error: WireError };

/** In-band `error` codes a session can send on its channel before closing it. */
export type TerminalErrorCode = "spawn-failed" | "invalid-message" | "invalid-open" | "no-shell" | "busy" | "no-session";

/** Largest terminal width or height a pty accepts (a 16-bit field). */
export const MAX_TERMINAL_DIMENSION = 65535;

/** A column or row count: an integer from 1 to 65535. The one size rule of open, attach and resize. */
export function isTerminalSize(value: unknown): value is number {
    return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= MAX_TERMINAL_DIMENSION;
}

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

export interface TerminalAttachOptions { sessionId: string; cols: number; rows: number }

export interface TerminalSessionSummary {
    id: string;
    label: string;
    shellId: string | null;
    cols: number;
    rows: number;
    /** A live channel exists (reload race: the page may take it over). */
    attached: boolean;
    /** Final status when the shell ended while the page was away; the screen is retained until attached. */
    exited: { exitCode: number | null; signal: number | null } | null;
}

export interface TerminalShells {
    shells: Array<{ id: string; label: string }>;
    defaultId: string;
}
