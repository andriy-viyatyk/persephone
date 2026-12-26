import type { IAiMember, IAiVisionDescriptor } from "ai-vision";

const PROCESS_MEMBERS: readonly IAiMember[] = [
    { name: "execute", kind: "method", signature: "execute(command, options?: { cwd, env, shell, name }) -> { jobId }", summary: "Spawn a shell or direct child process; call returns only { jobId }, so read output inside script.execute.", help: "The handle members (on, getText, getJson, getBytes, write, endStdin, kill) exist only inside script.execute.", caution: "runs a process with the user's privileges" },
];

export function describeProcess(_instance: unknown): IAiVisionDescriptor {
    return {
        kind: "Process",
        summary: "Spawn child processes.",
        members: PROCESS_MEMBERS,
        summarize: () => ({ kind: "Process" }),
    };
}
