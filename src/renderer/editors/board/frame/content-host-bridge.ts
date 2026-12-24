import { api } from "../../../../ipc/renderer/api";
import {
    NO_REPLY,
    type BoardToHostEvents,
    type BoardToHostRequests,
    type RequestParams,
} from "../../../../ipc/board-bridge/frame-protocol";
import { errMessage } from "../../../../shared/utils";
import { ui } from "../../../api/ui";
import { isProviderResolutionError } from "../../../content/registry";
import type { BoardEditorModel } from "../BoardEditorModel";
import { resolveBoardFileIcons } from "../board-file-icons";
import { BoardFrameSession, type BoardFrameStamp } from "./BoardFrameSession";
import { BoardFrameEndpoint } from "./BoardFrameEndpoint";
import { BoardEditsFlush } from "./board-edits-flush";
import { editorRaiser } from "../../../api/dialogs/agent-visibility";

export class ContentHostBridge {
    private unsubscribe: (() => void) | undefined;

    private readonly flush: BoardEditsFlush;
    private detachFlush: (() => void) | undefined;

    constructor(
        private readonly model: BoardEditorModel,
        private readonly session: BoardFrameSession,
        private readonly endpoint: BoardFrameEndpoint,
    ) {
        this.flush = new BoardEditsFlush(session, endpoint);
    }

    setFlushHandler({ registered }: BoardToHostEvents["content.flushHandler"]): void {
        this.flush.setRegistered(registered);
    }

    async filePath(
        _params: RequestParams<BoardToHostRequests, "filePath">,
        context: Pick<BoardFrameStamp, "generation" | "frame">,
    ): Promise<string | undefined | typeof NO_REPLY> {
        const token = this.session.hostedPathToken;
        try {
            const path = await this.model.ensureContentPath();
            if (!this.session.isCurrent(context.generation, context.frame) || token !== this.session.hostedPathToken) return NO_REPLY;
            const updated = await api.updateBoardHostedPath(this.session.frameSessionId, token, path ?? null);
            if (!updated || !this.session.isCurrent(context.generation, context.frame)
                || token !== this.session.hostedPathToken) return NO_REPLY;
            return path;
        } catch (error: unknown) {
            if (isProviderResolutionError(error)) ui.notify(errMessage(error), "error", undefined, editorRaiser(this.model));
            throw error;
        }
    }

    async fileIcons({ names }: RequestParams<BoardToHostRequests, "fileIcons">) {
        if (!Array.isArray(names)) throw new Error("icons.forFiles() expects an array of file names.");
        return resolveBoardFileIcons(names);
    }

    setContent({ content }: BoardToHostEvents["content.set"]): void {
        const next = typeof content === "string" ? content : "";
        this.model.applyBoardContent(next);
    }

    saveContent(): void {
        this.model.saveBoardContent();
    }

    sendInitialContent(): void {
        const host = this.model.contentHost;
        if (!host) return;
        const { content, language } = host.state.get();
        this.endpoint.emit("host.content", { content, language });
    }

    start(): void {
        this.detachFlush?.();
        this.detachFlush = this.model.attachBoardEditsSource(this.flush.ask);
        this.unsubscribe?.();
        this.unsubscribe = this.model.subscribeBoardContent((content) => {
            if (!this.session.isAlive) return;
            const host = this.model.contentHost;
            if (host) this.endpoint.emit("host.content", { content, language: host.state.get().language });
        });
    }

    dispose(): void {
        this.detachFlush?.();
        this.detachFlush = undefined;
        this.unsubscribe?.();
        this.unsubscribe = undefined;
    }
}
