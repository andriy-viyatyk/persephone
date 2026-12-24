import { api } from "../../../../ipc/renderer/api";
import {
    NO_REPLY,
    type BoardToHostEvents,
    type BoardToHostRequests,
    type RequestParams,
} from "../../../../ipc/board-bridge/frame-protocol";
import { errMessage } from "../../../../shared/utils";
import { isPlainLocalPath } from "../../../core/utils/file-path";
import { ui } from "../../../api/ui";
import { isProviderResolutionError } from "../../../content/registry";
import type { BoardEditorModel } from "../BoardEditorModel";
import type { BoardContentLink } from "../model/BoardContentFrames";
import { resolveBoardFileIcons } from "../board-file-icons";
import { BoardFrameSession, type BoardFrameStamp } from "./BoardFrameSession";
import { BoardFrameEndpoint } from "./BoardFrameEndpoint";
import { BoardEditsFlush } from "./board-edits-flush";
import { editorRaiser } from "../../../api/dialogs/agent-visibility";

export class ContentHostBridge {
    private readonly flush: BoardEditsFlush;
    private readonly link: BoardContentLink;
    private detachMoved: (() => void) | undefined;

    constructor(
        private readonly model: BoardEditorModel,
        private readonly session: BoardFrameSession,
        private readonly endpoint: BoardFrameEndpoint,
    ) {
        this.flush = new BoardEditsFlush(session, endpoint);
        // Attached here: a write can arrive while the session still starts.
        this.link = model.attachBoardFrame({
            pull: this.flush.ask,
            send: (content) => {
                const host = this.model.contentHost;
                if (host && this.session.isAlive) {
                    this.endpoint.emit("host.content", { content, language: host.state.get().language });
                }
            },
        });
        this.detachMoved = model.contentFile.onMoved(() => void this.documentMoved());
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

    setContent({ content, base, flushed }: BoardToHostEvents["content.set"]): void {
        this.link.write({
            content: typeof content === "string" ? content : "",
            base: typeof base === "string" ? base : undefined,
            flushed: flushed === true,
        });
    }

    saveContent(): void {
        this.model.saveBoardContent();
    }

    sendInitialContent(): void {
        const host = this.model.contentHost;
        if (host) this.link.push(host.state.get().content);
    }

    dispose(): void {
        this.detachMoved?.();
        this.detachMoved = undefined;
        this.link.detach();
    }

    /** Main first: the board's next read of the new path must be allowed. */
    private async documentMoved(): Promise<void> {
        const stamp = this.session.current();
        if (!stamp) return;
        const token = this.session.hostedPathToken;
        const filePath = this.model.contentFile.currentPath();
        const materialize = !!filePath && !isPlainLocalPath(filePath);
        await api.updateBoardHostedPath(this.session.frameSessionId, token, filePath && !materialize ? filePath : null);
        if (!this.session.isCurrent(stamp.generation, stamp.frame) || token !== this.session.hostedPathToken
            || this.model.contentFile.currentPath() !== filePath) return;
        this.endpoint.emit("document.moved", {
            filePath, sourceUrl: this.model.sourceInbox.currentSourceUrl(), materialize,
        });
    }
}
