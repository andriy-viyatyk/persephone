import { readDataFile, writeFileAtomic } from "../../../shared/node/durable-file";
import { KeyedSerialQueue } from "../../../shared/serial-queue";
import { comparePathKey } from "../../core/utils";
import { BoardRpcError, fileAccessError } from "./errors";

/** Conditional writes of one file run one after the other, whatever spelling the board used. */
const queues = new KeyedSerialQueue();

/** Replace `file` atomically only while it still holds `expected` (null: it does not exist); else `conflict`. */
export function writeIfUnchanged(file: string, body: Buffer, expected: string | null): Promise<void> {
    return queues.run(comparePathKey(file), async () => {
        const read = await readDataFile(file, (content) => content.toString("utf8"));
        if (read.status === "locked" || read.status === "invalid") throw fileAccessError(read.error);
        const current = read.status === "ok" ? read.value : null;
        if (current !== expected) throw new BoardRpcError("conflict", "The file changed since it was read.");
        try { await writeFileAtomic(file, body); }
        catch (error: unknown) { throw fileAccessError(error); }
    });
}
