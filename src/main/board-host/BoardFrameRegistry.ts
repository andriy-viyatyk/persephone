import type { WebContents } from "electron";
import { BOARD_CDP_TAB } from "../../ipc/api-types";
import {
    boardFrameKey,
    type BoardFrameKey,
    type BoardFrameSessionId,
    type BoardFrameTab,
    type BoardOwnerId,
    type PageId,
} from "../../shared/board/board-ids";

export interface BoardFrameRegistration {
    key: BoardFrameKey;
    ownerId: BoardOwnerId;
    tab: BoardFrameTab;
    host: WebContents;
    boardHost: string;
    frameSessionId?: BoardFrameSessionId;
    title?: string;
    pageId?: PageId;
    sessionId?: string;
}

type RegistrationListener = (key: BoardFrameKey, registration: BoardFrameRegistration | undefined, previous: BoardFrameRegistration | undefined) => void;

/** Live board frames by CDP key. The registry is the only place that builds a key (`boardFrameKey`); readers use the fields. */
export class BoardFrameRegistry {
    private readonly registrations = new Map<BoardFrameKey, BoardFrameRegistration>();
    private readonly changeListeners = new Set<RegistrationListener>();

    public onRegistrationChanged(listener: RegistrationListener): () => void {
        this.changeListeners.add(listener);
        return () => this.changeListeners.delete(listener);
    }

    public register(
        ownerId: BoardOwnerId,
        tab: BoardFrameTab,
        host: WebContents,
        boardHost: string,
        frameSessionId?: BoardFrameSessionId,
        title?: string,
        pageId?: PageId,
    ): { registration: BoardFrameRegistration; previous: BoardFrameRegistration | undefined } {
        const key = boardFrameKey(ownerId, tab);
        const previous = this.registrations.get(key);
        const registration: BoardFrameRegistration = { key, ownerId, tab, host, boardHost, frameSessionId, title, pageId };
        this.registrations.set(key, registration);
        for (const listener of this.changeListeners) listener(key, registration, previous);
        return { registration, previous };
    }

    /** Removes the frame (only the one of `frameSessionId` when given); returns the key when the removal applied, even if no frame was registered. */
    public unregister(ownerId: BoardOwnerId, tab: BoardFrameTab, frameSessionId?: BoardFrameSessionId): BoardFrameKey | undefined {
        const key = boardFrameKey(ownerId, tab);
        const registration = this.registrations.get(key);
        if (frameSessionId !== undefined && registration?.frameSessionId !== frameSessionId) return undefined;
        this.registrations.delete(key);
        for (const listener of this.changeListeners) listener(key, undefined, registration);
        return key;
    }

    /** Removes every frame of one host window and returns their keys. */
    public unregisterHost(hostId: number): BoardFrameKey[] {
        const hosted = [...this.registrations.values()].filter((registration) => registration.host.id === hostId);
        for (const { ownerId, tab } of hosted) this.unregister(ownerId, tab);
        return hosted.map((registration) => registration.key);
    }

    public get(key: BoardFrameKey): BoardFrameRegistration | undefined {
        return this.registrations.get(key);
    }

    public has(key: BoardFrameKey): boolean {
        return this.registrations.has(key);
    }

    /** The main-tab frames of one board host. */
    public mainFrames(boardHost: string): BoardFrameRegistration[] {
        return [...this.registrations.values()].filter((registration) =>
            registration.tab === BOARD_CDP_TAB && registration.boardHost === boardHost);
    }

    /** The one live frame of this board host, frame session and tab; undefined unless exactly one matches. */
    public findFrame(boardHost: string, frameSessionId: BoardFrameSessionId, tab: BoardFrameTab): BoardFrameRegistration | undefined {
        const matches = [...this.registrations.values()].filter((registration) =>
            registration.tab === tab && registration.boardHost === boardHost
            && registration.frameSessionId === frameSessionId && !registration.host.isDestroyed());
        return matches.length === 1 ? matches[0] : undefined;
    }

    /** The registration of whichever tab (main or secondary) this frame session is. */
    public findByFrameSession(frameSessionId: BoardFrameSessionId): BoardFrameRegistration | undefined {
        for (const registration of this.registrations.values()) {
            if (registration.frameSessionId === frameSessionId) return registration;
        }
        return undefined;
    }
}

export const boardFrameRegistry = new BoardFrameRegistry();
