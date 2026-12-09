import type { MessagePortMain } from "electron";
import type { WireError } from "../shared/wire-error";
import { OWNER_RELEASED_CODE } from "../shared/channel-resume";
import type { TerminalSessionSummary } from "./terminal-messages";

/** Equals the Terminal board's own tab limit. Counted over live, detached and exited sessions, so a detach never adds a session. */
export const MAX_SESSIONS_PER_OWNER = 16;
/** Bounds the mirrors' memory across all owners (a full mirror is about 7-12 MB). */
export const MAX_SESSIONS_TOTAL = 64;

export interface HostSession {
    readonly sessionId: string;
    /** Undefined for a session that does not outlive its channel. */
    readonly ownerKey: string | undefined;
    /** Undefined while detached. */
    readonly channelId: string | undefined;
    summary(): TerminalSessionSummary;
    attach(port: MessagePortMain, channelId: string, size: { cols: number; rows: number }): Promise<void>;
    /** Sets closingByHost, closes the channel with the frame, kills the pty and disposes the mirror. */
    closeFromHost(reason: WireError): void;
}

/** Index of the host's sessions by owner and channel. The limits apply to sessions that have an owner. */
export class SessionRegistry {
    private readonly sessions = new Set<HostSession>();

    /** False when an owner-keyed session would exceed a limit; the session is then not added. */
    add(session: HostSession): boolean {
        if (session.ownerKey !== undefined) {
            let owned = 0;
            let total = 0;
            for (const entry of this.sessions) {
                if (entry.ownerKey === undefined) continue;
                total++;
                if (entry.ownerKey === session.ownerKey) owned++;
            }
            if (owned >= MAX_SESSIONS_PER_OWNER || total >= MAX_SESSIONS_TOTAL) return false;
        }
        this.sessions.add(session);
        return true;
    }

    remove(session: HostSession): void { this.sessions.delete(session); }

    byChannel(channelId: string): HostSession | undefined {
        for (const session of this.sessions) if (session.channelId === channelId) return session;
        return undefined;
    }

    find(ownerKey: string, sessionId: string): HostSession | undefined {
        for (const session of this.sessions) if (session.ownerKey === ownerKey && session.sessionId === sessionId) return session;
        return undefined;
    }

    /** Oldest first. */
    list(ownerKey: string): TerminalSessionSummary[] {
        return [...this.sessions].filter((session) => session.ownerKey === ownerKey).map((session) => session.summary());
    }

    releaseOwner(ownerKey: string): void {
        for (const session of [...this.sessions]) {
            if (session.ownerKey === ownerKey) session.closeFromHost({ code: OWNER_RELEASED_CODE, message: "The terminal's page was closed." });
        }
    }

    closeAll(reason: WireError): void {
        for (const session of [...this.sessions]) session.closeFromHost(reason);
    }
}
