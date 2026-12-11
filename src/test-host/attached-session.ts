import { EnvironmentStopError } from "./attention-policy.js";
import type { McpClient } from "./client.js";
import { errMessage } from "../shared/utils.js";
import type { TestWindowOwner } from "./test-window.js";

/** What `dispose` needs, supplied by the runner from the `RunSession` (`currentClient`, the open test window if any). */
export interface AttachedTarget { client: McpClient | undefined; testWindow: TestWindowOwner | undefined; }
export interface AttachedOutcome { setupFailure: unknown; environmentStop: string | undefined; }

/** Attach-mode state and teardown: the unseen-mode baseline/restore and the test-window disposal or identity check. */
export class AttachedSession {
    private baseline: boolean | undefined;
    private restorePending = false;

    /** Reads the app's unseen-mode state and turns it on for the run (attach mode only; the caller checks `configuration.attach`). */
    async start(client: McpClient): Promise<void> {
        const previousState = await client.call("main.unseenMode.enabled");
        if (typeof previousState !== "boolean") throw new Error("main.unseenMode.enabled did not return a boolean.");
        this.baseline = previousState;
        this.restorePending = true;
        await client.call("main.unseenMode.enable", []);
    }

    /** Disposes the created test window (or checks the selected window's identity) and restores unseen mode. */
    async dispose(target: AttachedTarget, outcome: AttachedOutcome): Promise<AttachedOutcome> {
        let { setupFailure, environmentStop } = outcome;
        const { testWindow } = target;
        if (testWindow) {
            try {
                const client = target.client;
                if (!client) setupFailure ??= new Error("MCP client was not initialized during test-window teardown.");
                else if (testWindow.mode === "attached-created") await testWindow.disposeCreatedWindow(client);
                else await testWindow.assertIdentity(client);
            } catch (error) { if (error instanceof EnvironmentStopError) environmentStop ??= error.message; else setupFailure ??= error; }
        }
        if (this.restorePending) {
            const client = target.client;
            if (!client) {
                setupFailure = fold(setupFailure, new Error("Attached unseen-mode restoration failed: MCP client was not initialized."));
            } else try {
                await client.call(this.baseline ? "main.unseenMode.enable" : "main.unseenMode.disable", []);
            } catch (error) {
                setupFailure = fold(setupFailure, new Error(`Attached unseen-mode restoration failed: ${errMessage(error)}`, { cause: error }));
            }
        }
        return { setupFailure, environmentStop };
    }
}

/** An earlier setup failure keeps its text and gains the restore error on the next line. */
function fold(existing: unknown, restoreError: Error): unknown {
    return existing ? new Error(`${errMessage(existing)}\n${restoreError.message}`, { cause: existing }) : restoreError;
}
