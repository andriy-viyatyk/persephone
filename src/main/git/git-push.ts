import { GIT_PUSH_DEADLINE_MS, gitErrorOutput, runGit, type GitTarget } from "./git-runner";

export type PushRejection = "moved" | "refused" | "other";

/** Classify the output of a failed `git push`. */
export function classifyPushRejection(output: string): PushRejection {
    if (/\[remote rejected\]/i.test(output)) return "refused";
    if (/\[rejected\].*(?:fetch first|non-fast-forward)|(?:fetch first|non-fast-forward).*\[rejected\]/i.test(output)) return "moved";
    return "other";
}

export type PushOutcome = "pushed" | "refused" | "moved";

export interface PushOptions {
    atomic?: boolean;
    /** Asked when the push errors, before the error is classified: true means the push landed anyway (treated as pushed). */
    didLand?: () => Promise<boolean>;
}

/** Push refspecs to `origin` (bounded by the push deadline). `other` failures are rethrown. */
export async function pushRefspecs(target: GitTarget, refspecs: string[], options: PushOptions = {}): Promise<PushOutcome> {
    try {
        await runGit(target, ["push", ...(options.atomic ? ["--atomic"] : []), "origin", ...refspecs],
            { noLazyFetch: false, deadlineMs: GIT_PUSH_DEADLINE_MS });
        return "pushed";
    } catch (error) {
        if (options.didLand && await options.didLand()) return "pushed";
        const rejection = classifyPushRejection(gitErrorOutput(error));
        if (rejection === "other") throw error;
        return rejection;
    }
}

/** Marks an attempt whose push lost a race; carries the caller's "moved again" error. */
export class PushMoved {
    constructor(readonly movedAgain: () => Error) {}
}

/** Run an attempt; when it reports `PushMoved` run it once more; a second `PushMoved` throws that marker's error. */
export async function retryOnceWhenMoved<T>(attempt: () => Promise<T | PushMoved>): Promise<T> {
    for (let moves = 0; ; moves++) {
        const result = await attempt();
        if (!(result instanceof PushMoved)) return result;
        if (moves > 0) throw result.movedAgain();
    }
}
