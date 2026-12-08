import type { BoardToHostRequests, RequestParams } from "../../../../ipc/board-bridge/frame-protocol";
import type { BoardEditorModel } from "../BoardEditorModel";

/** Routes a trusted main-frame request to the owning board model's page-title state. */
export class PageTitleBridge {
    constructor(private readonly model: BoardEditorModel) { }

    async set({ title }: RequestParams<BoardToHostRequests, "page.setTitle">): Promise<void> {
        await this.model.pageTitle.set(title);
    }
}
