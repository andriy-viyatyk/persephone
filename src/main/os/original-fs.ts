import { createRequire } from "node:module";
import type fs from "node:fs";

/**
 * Electron's patched `fs` shows an `.asar` file as a folder, keeps it open after a `stat`, and throws on one that
 * is not a valid archive. Work on real files goes through this one.
 */
export const originalFs = createRequire(__filename)("original-fs") as typeof fs;
