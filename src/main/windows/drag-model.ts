import type { PageDescriptor } from "../../shared/persistence";
import type { TabDragRequest } from "../../shared/types";
import { movePageToWindow } from "./page-move";

/** A dragend that nothing accepted waits this long for a drop before it detaches the page. */
const TAB_DETACH_DELAY_MS = 100;
/** A drop can reach main after the source's dragend; an accepted drag is kept this long for it. */
const TAB_DROP_WAIT_MS = 5000;

interface TabDrag {
    dragId: string;
    sourceWindowIndex: number;
    page: PageDescriptor;
}

/** The one tab drag in progress. It is used once: by a drop or by a detach. */
class DragModel {
    private drag: TabDrag | undefined;

    handle(senderIndex: number, request: TabDragRequest): void {
        switch (request.kind) {
            case "detach":
                void movePageToWindow(senderIndex, undefined, request.page);
                return;
            case "start":
                this.drag = { dragId: request.dragId, sourceWindowIndex: senderIndex, page: request.page };
                return;
            case "drop": {
                const drag = this.drag;
                if (drag?.dragId !== request.dragId || drag.sourceWindowIndex === senderIndex) return;
                this.drag = undefined;
                void movePageToWindow(drag.sourceWindowIndex, senderIndex, drag.page, request.targetPageId);
                return;
            }
            case "end": {
                const drag = this.drag;
                if (drag?.dragId !== request.dragId || drag.sourceWindowIndex !== senderIndex) return;
                const { dropPosition } = request;
                setTimeout(() => {
                    if (this.drag !== drag) return;
                    this.drag = undefined;
                    if (dropPosition) {
                        void movePageToWindow(senderIndex, undefined, drag.page, undefined, dropPosition);
                    }
                }, dropPosition ? TAB_DETACH_DELAY_MS : TAB_DROP_WAIT_MS);
            }
        }
    }
}

export const dragModel = new DragModel();
