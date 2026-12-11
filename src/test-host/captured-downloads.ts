import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { redactUrl } from "./url-redaction.js";
import { safeDownloadFilename } from "../shared/safe-download-filename.js";

export interface CapturedDownload { suggestedFilename: string; path: string; size: number; mimeType: string; url: string; }
export interface DownloadAttachment { suggestedFilename: string; path: string; size: number; mimeType: string; url: string; }

const CAPTURE_ROOT_NAME = "persephone-test-downloads";

/** Validate the app-owned capture path, copy it into run output, and remove the app-side file. */
export async function copyCapturedDownload(result: CapturedDownload, outputDirectory: string, scrub: (value: string) => string = (value) => value): Promise<{ result: CapturedDownload; attachment: DownloadAttachment }> {
    let trustedSource: string | undefined;
    let outputPath: string | undefined;
    let outputCreated = false;
    try {
        if (!result || typeof result !== "object" || typeof result.path !== "string" || typeof result.suggestedFilename !== "string"
            || typeof result.mimeType !== "string" || typeof result.url !== "string"
            || !Number.isSafeInteger(result.size) || result.size < 0 || hasParentSegment(result.path)) {
            throw new Error("Captured download result is invalid.");
        }
        const canonicalRoot = await fs.realpath(path.join(os.tmpdir(), CAPTURE_ROOT_NAME));
        const suppliedProfile = path.dirname(result.path);
        const canonicalProfile = await fs.realpath(suppliedProfile);
        if (path.dirname(canonicalProfile) !== canonicalRoot || path.basename(canonicalProfile) === "" || path.basename(canonicalProfile) === "." || path.basename(canonicalProfile) === "..") {
            throw new Error("Captured download source is outside the app capture folder.");
        }
        trustedSource = await fs.realpath(result.path);
        if (path.dirname(trustedSource) !== canonicalProfile) throw new Error("Captured download source is not a direct capture file.");
        const stat = await fs.stat(trustedSource);
        if (!stat.isFile() || stat.size !== result.size) throw new Error("Captured download size or file type did not match.");

        const directory = path.join(outputDirectory, "downloads");
        await fs.mkdir(directory, { recursive: true });
        const safeName = safeDownloadFilename(result.suggestedFilename);
        const extension = path.extname(safeName);
        const stem = extension ? safeName.slice(0, -extension.length) : safeName;
        outputPath = path.join(directory, safeName);
        let relative = "";
        for (let suffix = 0; ; suffix++) {
            if (suffix) outputPath = path.join(directory, `${stem} (${suffix})${extension}`);
            try {
                await fs.copyFile(trustedSource, outputPath, fs.constants.COPYFILE_EXCL);
                outputCreated = true;
                relative = path.posix.join("downloads", path.basename(outputPath));
                break;
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
            }
        }
        await fs.unlink(trustedSource);
        const url = scrub(redactUrl(result.url) ?? "[redacted URL]");
        const copied = { suggestedFilename: result.suggestedFilename, path: outputPath, size: stat.size, mimeType: result.mimeType, url };
        return { result: copied, attachment: { suggestedFilename: result.suggestedFilename, path: relative, size: stat.size, mimeType: result.mimeType, url } };
    } catch (error) {
        if (outputCreated && outputPath) await fs.unlink(outputPath).catch((): void => undefined);
        if (trustedSource) await fs.unlink(trustedSource).catch((): void => undefined);
        throw new Error(error instanceof Error && error.message.startsWith("Captured download")
            ? error.message
            : "Could not copy captured download into the test output.", { cause: error });
    }
}

function hasParentSegment(value: string): boolean {
    return value.split(/[\\/]/).includes("..");
}
