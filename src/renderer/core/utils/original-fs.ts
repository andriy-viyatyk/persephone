/**
 * Node's `fs` without Electron's asar patch: an `.asar` is a file, not a folder. Loaded at run time, because the
 * production bundler does not know this Electron module and fails on a plain `require`.
 */
export const originalFs = require("module").createRequire(process.execPath)("original-fs") as typeof import("fs");
