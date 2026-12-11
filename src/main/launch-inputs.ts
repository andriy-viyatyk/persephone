import type { LaunchInput } from "../shared/launch-input";
import { launchOperands, parseLaunchArguments } from "./utils";
import { hasTestControllerArguments } from "./test-mode/arguments";

let startupInputs: LaunchInput[] = parseLaunchInputs(process.argv, process.cwd());
let boardStartupInputs: LaunchInput[] = startupInputs.filter((input) => input.kind === "board");
startupInputs = startupInputs.filter((input) => input.kind !== "board");

export function parseLaunchInputs(commandLine: string[], workingDirectory: string): LaunchInput[] {
    // Controller arguments and their separate values are not files to open in the app window.
    if (hasTestControllerArguments(commandLine)) return [];
    return parseLaunchArguments(launchOperands(commandLine), workingDirectory);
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
