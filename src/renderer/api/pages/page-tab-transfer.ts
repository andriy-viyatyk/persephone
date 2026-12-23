import { appWindow } from "../window/window";
import { parseObject } from "../../core/utils/parse-utils";

const TAB_MIME = "application/persephone-tab";

/** Write the cross-window drag data; returns the new drag's id. Call only from `dragstart`. */
export function writeTabTransfer(dataTransfer: DataTransfer): string {
    const dragId = crypto.randomUUID();
    dataTransfer.setData(TAB_MIME, JSON.stringify({ sourceWindowIndex: appWindow.windowIndex, dragId }));
    return dragId;
}

/** The drag id of a tab dragged from another window. Untrusted: main checks it. */
export function foreignTabDragId(dataTransfer: DataTransfer | null): string | undefined {
    const data = parseObject(dataTransfer?.getData(TAB_MIME)) as
        { sourceWindowIndex?: unknown; dragId?: unknown } | undefined;
    if (typeof data?.sourceWindowIndex !== "number" || data.sourceWindowIndex === appWindow.windowIndex) return undefined;
    return typeof data.dragId === "string" ? data.dragId : undefined;
}
