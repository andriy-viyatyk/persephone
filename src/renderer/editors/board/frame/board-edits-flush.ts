import { errMessage } from "../../../../shared/utils";
import { withTimeout } from "../../../core/utils/utils";
import type { BoardFrameEndpoint } from "./BoardFrameEndpoint";
import type { BoardFrameSession } from "./BoardFrameSession";

/** A healthy board answers in milliseconds, a drawing with large images in a few hundred;
 *  a user accepts two seconds on a close but not five. */
const BOARD_FLUSH_LIMIT_MS = 2_000;

/** Asks one board frame for the text it has not handed to its content host yet. */
export class BoardEditsFlush {
    private registered = false;
    /** Requests past the limit that have not settled: the frame is not asked again until they do. */
    private overdue = 0;

    constructor(private readonly session: BoardFrameSession, private readonly endpoint: BoardFrameEndpoint) {
        session.onRetire(() => { this.registered = false; }); // the endpoint fails the pending requests
    }

    setRegistered(registered: boolean): void {
        this.registered = registered === true;
    }

    /** `undefined` when the frame has nothing to be asked for. */
    readonly ask = (): Promise<void> | undefined => {
        const stamp = this.registered && !this.overdue ? this.session.current() : undefined;
        if (!stamp) return undefined;
        let late = false;
        const settled = this.endpoint.request("content.flush", {}).then(
            () => true,
            (error: unknown) => {
                // A removed or reloaded frame just ends the wait.
                if (this.session.isCurrent(stamp.generation, stamp.frame)) this.log(errMessage(error));
                return true;
            },
        ).then((answered) => {
            if (late) this.overdue--;
            return answered;
        });
        return withTimeout(settled, BOARD_FLUSH_LIMIT_MS, false).then((answered) => {
            if (answered) return;
            late = true;
            this.overdue++;
            this.log("No answer within 2 seconds.");
        });
    };

    private log(reason: string): void {
        this.session.log("warn", `The board did not hand over its last edits: ${reason}`, { anyFrame: true });
    }
}
