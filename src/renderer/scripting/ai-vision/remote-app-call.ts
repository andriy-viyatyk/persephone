import type { IAiRemoteRequest } from "ai-vision";
import { appCallTimeout } from "../../api/ai-vision-call-timeout";
import { isPositiveIntegerTimeout, resolveBoardCallTimeout, type BoardCallTimeoutLevel } from "../../../shared/ai-vision-timeout";
import type { IAiCallContext } from "./root";

export interface IRemoteAppTimeout {
    readonly ms: number;
    readonly level: BoardCallTimeoutLevel;
    readonly label: string;
    /** Thrown when the remote `.app` request exceeds `ms`. */
    readonly error: Error;
    /** Thrown when a multi-view elements read exceeds `ms` (board). */
    aggregateError(views: readonly string[]): Error;
}

/**
 * The four-level timeout (per-call, remote-declared, boards.callTimeoutMs, 30 s) of one request to a
 * page-authored `.app` model, with the agent-visible errors for it. `pageId` spells the agent path
 * `pages["<id>"].editor.app.<path>`; without a page it is `app.<path>`.
 */
export function remoteAppTimeout(
    callContext: IAiCallContext | undefined,
    request: Pick<IAiRemoteRequest, "path" | "timeoutMs">,
    pageId: string | undefined,
): IRemoteAppTimeout {
    const perCall = callContext?.timeoutMs;
    const timeout = resolveBoardCallTimeout(
        isPositiveIntegerTimeout(perCall) ? perCall : undefined,
        isPositiveIntegerTimeout(request.timeoutMs) ? request.timeoutMs : undefined,
        appCallTimeout.explicit(),
    );
    const path = request.path || "<root>";
    const agentPath = pageId ? `pages[${JSON.stringify(pageId)}].editor.app.${path}` : `app.${path}`;
    return {
        ...timeout,
        error: new Error(
            `AiVision request timed out at level ${timeout.level} (${timeout.label}) for path ${JSON.stringify(agentPath)}.`,
        ),
        aggregateError: (views) => new Error(
            `AiVision elements aggregation timed out at level ${timeout.level} (${timeout.label}) `
                + `while querying views: ${views.join(", ")}.`,
        ),
    };
}
