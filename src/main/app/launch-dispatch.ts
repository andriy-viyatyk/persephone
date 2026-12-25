import type { LaunchInput } from "../../shared/launch-input";
import { errMessage } from "../../shared/utils";
import { openWindows } from "../windows/open-windows";
import { appLifecycle } from "./app-lifecycle";
import { parseLaunchInputs, takeBoardStartupInputs, takeStartupInputsForMain } from "./launch-inputs";
import { argumentOperands, parseLaunchArguments, resolveBoardRoot } from "../core/utils";

/** A launch from outside (second instance, pipe): held until the app has started and while it quits. */
export function receiveLaunch(run: () => void): void {
    if (!appLifecycle.launch(run)) openWindows.revealWindowsAskedByQuit();
}

/** Second instance: a launch with no inputs just reveals the app. */
export function handleSecondInstance(commandLine: string[], workingDirectory: string): void {
    openFromOutside(parseLaunchInputs(commandLine, workingDirectory));
}

/** The launcher's `ARGS` line: the arguments as typed and the caller's folder. */
export function handleLauncherArguments(args: string[], cwd: string): void {
    openFromOutside(parseLaunchArguments(argumentOperands(args), cwd));
}

function openFromOutside(inputs: LaunchInput[]): void {
    if (inputs.length === 0) openWindows.bringToFront();
    dispatchLaunchInputs(inputs);
}

/** The one launch path: board inputs open their windows at once; every other input waits for the normal
 *  window's renderer, or a launch that arrives while the window is loading loses its file (BUG-8). */
export function dispatchLaunchInputs(inputs: LaunchInput[]): void {
    if (inputs.some((input) => input.kind !== "board")) openWindows.bringToFront();
    for (const input of inputs) if (input.kind === "board") openWindows.openBoardWindow(input.path);
    void openNormalInputs(inputs).catch((error: unknown) => console.warn("Launch input failed: " + errMessage(error)));
}

/** Startup row: only a launch with board inputs is dispatched from main. Otherwise the normal window pulls the
 *  inputs after its startup page restore (`getStartupInputs`, app-startup.ts "startup-inputs" row). */
export function dispatchStartupLaunch(): void {
    const boards = takeBoardStartupInputs();
    openWindows.restoreState(boards.length === 0);
    if (boards.length) dispatchLaunchInputs([...boards, ...takeStartupInputsForMain()]);
}

/** The `openBoardWindow` IPC: the same board-folder rule as every launch path, with a reason the renderer can show. */
export async function openBoardWindowRequest(boardRoot: string): Promise<void> {
    if (typeof boardRoot !== "string" || !boardRoot.trim()) throw new Error("Invalid board root.");
    const root = resolveBoardRoot(boardRoot, process.cwd());
    if (!root) throw new Error(`Not a board folder: "${boardRoot}" is missing or has no board-manifest.json.`);
    openWindows.openBoardWindow(root.path);
}

/** The `openNewWindow` IPC: a new normal window, with `filePath` opened in it once its renderer is ready. */
export async function openNewWindow(filePath?: string): Promise<number> {
    const created = openWindows.createWindow();
    if (!filePath) return created.index;
    await openWindows.waitUntilReady(created.index);
    created.window?.send("eOpenFile", filePath);
    created.window?.focus();
    return created.index;
}

/** Inputs whose window was lost; the next launch delivers them. */
const undelivered: LaunchInput[] = [];

async function openNormalInputs(inputs: LaunchInput[]): Promise<void> {
    const normalInputs = [...undelivered.splice(0), ...inputs.filter((input) => input.kind !== "board")];
    if (!normalInputs.length) return;
    try {
        await openWindows.whenNormalWindowReady();
    } catch {
        // The window was closed or lost its renderer while starting: one more try.
        try {
            await openWindows.whenNormalWindowReady();
        } catch (error: unknown) {
            undelivered.push(...normalInputs);
            throw error;
        }
    }
    normalInputs.forEach(openNormalInput);
}

function openNormalInput(input: LaunchInput): void {
    const window = openWindows.ensureNormalWindow();
    switch (input.kind) {
        case "file": window.send("eOpenFile", input.path); break;
        case "url": window.send("eOpenExternalUrl", input.url); break;
        case "diff": window.send("eOpenDiff", { firstPath: input.firstPath, secondPath: input.secondPath }); break;
        case "board": return;
    }
    window.focus();
}
