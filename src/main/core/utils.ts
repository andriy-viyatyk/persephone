import { parseApplicationProfile } from "../app/application-profile";
import path from 'path';
import fs from 'fs';
import { app } from 'electron';
import type { LaunchInput } from "../../shared/launch-input";
import { BoardRoot } from "../../shared/board/board-root";
import { BOARD_MANIFEST_FILE } from "../../shared/board/board-manifest-schema";
import { isKeyInside, resolvedPathCompareKey, type PathContainmentOptions } from "../../shared/path-containment";
import { stripTestInstanceOptions } from "../../ipc/test-host-protocol";
import { launchOperandToLocalPath } from "../app/launch-operand";
import { withoutLongPathPrefix } from "../../shared/platform";

/** Comparison key for non-board paths. Board roots use BoardRoot.key. */
export function comparePathKey(filePath: string): string {
    return resolvedPathCompareKey(path.resolve(filePath));
}

export function isPathInside(parent: string, child: string, options?: PathContainmentOptions): boolean {
    return isKeyInside(comparePathKey(parent), comparePathKey(child), options);
}

export const preparePath = (dirPath: string): boolean => {
    if (!fs.existsSync(dirPath)) {
        try {
            fs.mkdirSync(dirPath, { recursive: true });
        } catch (err) {
            return false;
        }
    }
    return true;
};

let appRootPath = undefined as string | undefined;
export const getAppRootPath = (): string => {
    if (appRootPath === undefined) {
        appRootPath = app.isPackaged
            ? process.resourcesPath
            : path.join(__dirname, '../../');
    }

    return appRootPath;
}

let resourcesPath = undefined as string | undefined;
export const getAssetPath = (...paths: string[]): string => {
    if (resourcesPath === undefined) {
        resourcesPath = app.isPackaged
            ? path.join(process.resourcesPath, 'assets')
            : path.join(__dirname, '../../assets');
    }

    return path.join(resourcesPath, ...paths);
};

/** Resolve an external Node ESM host in both the dev and packaged layouts. */
export function getNodeHostEntryPath(fileName: string, devDir: string): string {
    return app.isPackaged
        ? getAssetPath(fileName)
        : path.join(__dirname, "..", devDir, fileName);
}

let dataFolder = undefined as string | undefined;
export const getDataFolder = (): string => {
    if (dataFolder === undefined) {
        const userFolder = app.getPath("userData");
        dataFolder = path.join(userFolder, "data");
    }

    return dataFolder;
};

function pathExists(filePath: string | undefined): boolean {
    if (!filePath) {
        console.warn('No file path provided');
        return false;
    }

    if (typeof filePath !== 'string' || filePath.trim() === '') {
        console.warn('Invalid file path string');
        return false;
    }

    try {
        if (!fs.existsSync(filePath)) {
            console.warn('File does not exist:', filePath);
            return false;
        }
    } catch (error) {
        console.warn('Error checking file path:', error?.message);
        return false;
    }

    return true;
}

export function isValidFilePath(filePath: string | undefined): boolean {
    if (!pathExists(filePath)) {
        return false;
    }

    try {
        const stats = fs.statSync(filePath);
        if (!stats.isFile()) {
            console.warn('Path is not a file (might be a directory):', filePath);
            return false;
        }
    } catch (error) {
        console.warn('Error reading file stats:', error?.message);
        return false;
    }

    return true;
}

/**
 * Accepts a file **or** a folder — the check for the "open this path" entry
 * points (cold-start argv, launcher pipe, second-instance).
 *
 * A folder is a legitimate thing to open: the renderer's content resolver stats
 * the path and opens a directory as an empty page with the Explorer panel rooted
 * at it, the same page the "Open Folder" tool produces. Everything downstream of
 * these entry points already handles that, so this predicate is the only thing
 * standing between Explorer's folder context menu and a working page.
 *
 * Entry points that need readable *content* (the DIFF pair) keep using
 * isValidFilePath — comparing a directory is meaningless.
 */
export function isValidOpenPath(filePath: string | undefined): boolean {
    return pathExists(filePath);
}

/** `--board x`, `--board=x` and the positional operands of a launch; every other `--` switch is dropped. */
export function argumentOperands(args: string[], skipAppPath = false): string[] {
    const operands: string[] = [];
    // Under `electron <appPath>` the first positional argument is the app path. It is not always the first
    // operand: Chromium moves switches such as `--board=<root>` ahead of it in the command line it hands to a
    // running instance, which is read only when a second instance sent no original arguments.
    let skip = skipAppPath;
    for (let index = 0; index < args.length; index += 1) {
        if (args[index] === "--board" && args[index + 1]) {
            operands.push("--board", args[index + 1]);
            index += 1;
        } else if (args[index].startsWith("--board=") && args[index].length > "--board=".length) {
            // The attached form survives Chromium's switch reordering.
            operands.push("--board", args[index].slice("--board=".length));
        } else if (!args[index].startsWith("--")) {
            if (skip) skip = false;
            else operands.push(args[index]);
        }
    }
    return operands;
}

/** Select launch operands from either packaged or `electron <appPath>` argv. */
export function launchOperands(argv: string[]): string[] {
    const { remainingArgs } = parseApplicationProfile(stripTestInstanceOptions(argv.slice(1)));
    return argumentOperands(remainingArgs, Boolean(process.defaultApp));
}

/** An operand as a path: long-path prefix removed, `file:` converted, resolved against the caller's folder. */
function resolveOperand(operand: string, cwd: string): string | undefined {
    const local = launchOperandToLocalPath(withoutLongPathPrefix(operand));
    return local === undefined ? undefined : path.resolve(cwd, local);
}

/** The one board-folder rule for every launch entry point and the openBoardWindow IPC: the path resolves to a
 *  directory that holds board-manifest.json. The pipe is reachable by any process of this user, so a path that
 *  fails this never opens a window. */
export function resolveBoardRoot(candidate: string, cwd: string): BoardRoot | undefined {
    const root = BoardRoot.tryFrom(path.resolve(cwd, candidate));
    if (!root) return undefined;
    try {
        if (!fs.statSync(root.path).isDirectory()) return undefined;
        return fs.existsSync(path.join(root.path, BOARD_MANIFEST_FILE)) ? root : undefined;
    } catch {
        return undefined;
    }
}

/** Parse ordered launch operands using the caller's working directory for relative paths. */
export function parseLaunchArguments(operands: string[], cwd: string): LaunchInput[] {
    const inputs: LaunchInput[] = [];

    for (let index = 0; index < operands.length; index += 1) {
        const operand = operands[index];
        if (operand === "--board") {
            const boardPath = operands[index + 1];
            index += 1;
            if (!boardPath) continue;
            const resolved = resolveOperand(boardPath, cwd);
            const boardRoot = resolved === undefined ? undefined : resolveBoardRoot(resolved, cwd);
            // Invalid board roots are ignored like invalid file inputs.
            if (boardRoot) inputs.push({ kind: "board", path: boardRoot.path });
            continue;
        }
        if (index === 0 && operand.toLowerCase() === "diff") {
            const firstOperand = operands[index + 1];
            const secondOperand = operands[index + 2];
            index += 2;
            if (!firstOperand || !secondOperand) continue;

            const firstPath = resolveOperand(firstOperand, cwd);
            const secondPath = resolveOperand(secondOperand, cwd);
            if (firstPath && secondPath && isValidFilePath(firstPath) && isValidFilePath(secondPath)) {
                inputs.push({ kind: "diff", firstPath, secondPath });
            }
            continue;
        }

        if (operand.startsWith("http://") || operand.startsWith("https://")) {
            inputs.push({ kind: "url", url: operand });
            continue;
        }

        const resolvedPath = resolveOperand(operand, cwd);
        if (resolvedPath === undefined) continue;

        if (isValidOpenPath(resolvedPath)) {
            inputs.push({ kind: "file", path: resolvedPath });
        }
    }

    return inputs;
}
