const { ipcRenderer } = require("electron"); // eslint-disable-line @typescript-eslint/no-var-requires
import { BoardDialogChannel, type BoardDialogRecord } from "../../../ipc/board-dialog-ipc";
import { boardFrameKey, type BoardFrameTab, type BoardOwnerId } from "../../../shared/board/board-ids";


export async function boardDialogs(ownerId: BoardOwnerId, tabId: BoardFrameTab): Promise<BoardDialogRecord[]> {
    const records = await ipcRenderer.invoke(BoardDialogChannel.list) as BoardDialogRecord[];
    return records.filter(record => record.key === boardFrameKey(ownerId, tabId));
}

export async function answerBoardDialog(ownerId: BoardOwnerId, tabId: BoardFrameTab, accept: boolean, promptText?: string): Promise<void> {
    const record = (await boardDialogs(ownerId, tabId)).find(item => item.disposition === "pending");
    if (!record) throw new Error("No pending board dialog is open in this view.");
    await ipcRenderer.invoke(BoardDialogChannel.answer, record.id, accept, promptText);
}
