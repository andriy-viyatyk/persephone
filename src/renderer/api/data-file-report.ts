import { t } from "../../shared/i18n/t";
import { keepAside, readDataFile } from "../../shared/node/durable-file";
import { errMessage } from "../../shared/utils";
import { fpBasename } from "../core/utils/file-path";
import { decodeBuffer } from "../core/utils/text-encoding";
import { onDataPath } from "./data-files";
import { ui } from "./ui";

export type KeptRead<T> =
    | { status: "ok"; value: T }
    | { status: "missing" }
    /** The file could not be parsed and was renamed to `copy`. */
    | { status: "kept"; copy: string; error: unknown }
    /** The file is there, was not read and could not be moved: it must not be overwritten. */
    | { status: "locked"; error: unknown };

/** Read a data file; one that `parse` refuses is renamed aside. Call inside the file's queue. */
export async function readOrKeepAside<T>(filePath: string, parse: (content: Buffer) => T): Promise<KeptRead<T>> {
    let failure: unknown;
    // A second read: another window can claim the file and write a new one between the read and the rename.
    for (let attempt = 0; attempt < 2; attempt++) {
        const read = await readDataFile(filePath, parse);
        if (read.status !== "invalid") return read;
        failure = read.error;
        try {
            const copy = await keepAside(filePath, read.content);
            if (copy) return { status: "kept", copy, error: read.error };
        } catch (error) {
            return { status: "locked", error };
        }
    }
    return { status: "locked", error: failure };
}

export function warnDataFile(message: string): void {
    void ui.notify(message, "warning", { persistent: true }, "app");
}

export function reportDamaged(filePath: string, copy: string): void {
    warnDataFile(t("api.dataFileDamaged", { file: fpBasename(filePath), copy }));
}

export function reportLocked(filePath: string): void {
    warnDataFile(t("api.dataFileLocked", { file: fpBasename(filePath) }));
}

export function reportSaveFailed(filePath: string, error: unknown): void {
    void ui.notify(
        t("api.dataFileSaveFailed", { file: fpBasename(filePath), error: errMessage(error) }),
        "error",
        { persistent: true },
        "app",
    );
}

/**
 * Read a JSON data file for a store that has no changes of its own to merge. `undefined`: missing, blank, or
 * damaged and kept aside (reported). Throws when the file is locked, so the caller must not write it.
 * @param validate returns the value, or throws when the content is not what the store writes.
 */
export async function readJsonData<T>(filePath: string, validate: (value: unknown) => T): Promise<T | undefined> {
    const read = await onDataPath(filePath, () => readOrKeepAside(filePath, (content) => {
        const text = decodeBuffer(content).content;
        return text.trim() ? { value: validate(JSON.parse(text)) } : undefined;
    }));
    if (read.status === "locked") throw read.error;
    if (read.status === "kept") reportDamaged(filePath, read.copy);
    return read.status === "ok" ? read.value?.value : undefined;
}
