import type { LaunchInput } from "../../shared/launch-input";
import { errMessage } from "../../shared/utils";
import { launchOperands, parseLaunchArguments } from "../core/utils";
import { hasTestControllerArguments } from "../test-mode/arguments";

let startupInputs: LaunchInput[] = parseLaunchInputs(process.argv, process.cwd());
let boardStartupInputs: LaunchInput[] = startupInputs.filter((input) => input.kind === "board");
startupInputs = startupInputs.filter((input) => input.kind !== "board");

export function parseLaunchInputs(commandLine: string[], workingDirectory: string): LaunchInput[] {
    // Controller arguments and their separate values are not files to open in the app window.
    if (hasTestControllerArguments(commandLine)) return [];
    // Must not throw: this runs at module load, where `main.ts` cannot report it yet.
    try {
        return parseLaunchArguments(launchOperands(commandLine), workingDirectory);
    } catch (error: unknown) {
        console.warn(`Launch arguments ignored: ${errMessage(error)}`);
        return [];
    }
}

/** Chromium reorders a second instance's command line; the lock data carries the original one. */
export function singleInstanceData(): { argv: string[] } {
    return { argv: process.argv };
}

export function secondInstanceCommandLine(commandLine: string[], data: unknown): string[] {
    const argv = (data as { argv?: unknown } | null | undefined)?.argv;
    return Array.isArray(argv) && argv.every((value) => typeof value === "string") ? argv : commandLine;
}

export function takeBoardStartupInputs(): LaunchInput[] {
    const inputs = boardStartupInputs;
    boardStartupInputs = [];
    return inputs;
}

export async function getStartupInputs(): Promise<LaunchInput[]> {
    const inputs = startupInputs;
    startupInputs = [];
    return inputs;
}

export function takeStartupInputsForMain(): LaunchInput[] {
    const inputs = startupInputs;
    startupInputs = [];
    return inputs;
}
