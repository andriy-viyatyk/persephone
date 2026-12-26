import type { TextFileModel } from "./TextFileModel";
import type { SaveProblem } from "./SourceSync";

export type SaveRefusedCode = "source-changed" | "source-unreadable" | "encoding-lossy" | "decoding-inexact";

/** A script or agent save that wrote nothing. The message is what `call` shows to an agent. */
export class SaveRefusedError extends Error {
    constructor(readonly code: SaveRefusedCode, message: string) {
        super(message);
        this.name = "SaveRefusedError";
    }
}

export function saveRefused(model: TextFileModel, problem: SaveProblem): SaveRefusedError {
    const { title, filePath, password, encrypted } = model.state.get();
    const pipe = model.pipe;
    const askUser = "Ask the user to press Ctrl+S in Persephone and choose.";
    if (problem.kind === "encoding") {
        return new SaveRefusedError("encoding-lossy",
            `Not saved: the encoding of "${title}" (${problem.encoding}) cannot hold some characters in the page. `
            + `Nothing was written. Remove those characters (page.content) and call save() again, or ask the user `
            + `to press Ctrl+S in Persephone and choose "Save as UTF-8".`);
    }
    if (problem.kind === "inexact") {
        return new SaveRefusedError("decoding-inexact",
            `Not saved: "${title}" holds bytes that are not valid ${problem.encoding} text; the page shows them as `
            + `U+FFFD and saving would replace them. Nothing was written. ` + askUser);
    }
    if (problem.kind === "unreadable") {
        return new SaveRefusedError("source-unreadable",
            `Not saved: the source of "${title}" could not be read (${problem.reason}), so it may differ from the `
            + `page. Nothing was written. Make the source readable and call save() again, or ask the user to press `
            + `Ctrl+S in Persephone.`);
    }
    const head = `Not saved: "${filePath || title}" changed on disk after this page loaded or last saved it, and `
        + `the page has other text. Nothing was written. `;
    // The app.fs ways are offered only for a plain file: for an encrypted one they would write plain text.
    const plainFile = !!filePath && pipe?.provider.type === "file" && pipe.transformers.length === 0
        && !password && !encrypted;
    if (!plainFile) return new SaveRefusedError("source-changed", head + askUser);
    const encoding = pipe.encoding && pipe.encoding !== "utf-8" ? `, ${JSON.stringify(pipe.encoding)}` : "";
    const path = JSON.stringify(filePath);
    return new SaveRefusedError("source-changed", head
        + `To keep the page's text: await app.fs.write(${path}, page.content${encoding}), then save() again. `
        + `To keep the file's text: page.content = await app.fs.read(${path}), then save() again. `
        + `Or ask the user to press Ctrl+S in Persephone and choose.`);
}
