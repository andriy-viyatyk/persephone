import { RunnerChannel, type RunnerJobMsg, type RunnerKillMsg, type RunnerStartMsg, type RunnerStdinMsg } from "../runner-channels";
import * as commandRunner from "../../main/processes/command-runner";
import { startRendererJob } from "../../main/toolsets/toolset-runs";
import { guardedIpcOn } from "../../main/ipc/ipc-sender-guard";

export function initCommandRunnerHandlers(): void {
    guardedIpcOn(RunnerChannel.start, (event, message: RunnerStartMsg) => startRendererJob(event, message));
    guardedIpcOn(RunnerChannel.stdin, (_event, message: RunnerStdinMsg) => commandRunner.writeStdin(message));
    guardedIpcOn(RunnerChannel.endStdin, (_event, message: RunnerJobMsg) => commandRunner.endStdin(message));
    guardedIpcOn(RunnerChannel.kill, (_event, message: RunnerKillMsg) => commandRunner.kill(message));
}
