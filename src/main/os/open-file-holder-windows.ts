import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import type { OpenFilesBackend } from "./open-file-holder";

const HELD = new Set(["EPERM", "EACCES", "EBUSY"]);

export function createWindowsOpenFiles(): OpenFilesBackend {
    return {
        // Windows refuses to rename a file that another process holds without delete sharing, as Git does.
        async removeIfNotOpen(file) {
            const aside = `${file}.stale-${randomUUID()}`;
            try { await fs.rename(file, aside); }
            catch (error) {
                const code = (error as NodeJS.ErrnoException).code;
                if (code === "ENOENT") return "absent";
                if (code && HELD.has(code)) return "open";
                throw error;
            }
            await fs.rm(aside, { force: true }).catch((): undefined => undefined);
            return "removed";
        },
    };
}
