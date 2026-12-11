import { run } from "./runner.js";
import { errMessage } from "../shared/utils.js";
import { test as createTestDescriptor, type TestFunction } from "./test-api.js";
import { decodeHostConfiguration, TEST_HOST_CONFIG_MARKER } from "../ipc/test-host-protocol.js";
import { redirectGlobalConsoleToStderr } from "./json-lines-reporter.js";

declare global { var test: TestFunction; }

/** Flush both output streams, then exit: a utility process does not exit when its event loop is idle. */
function exitAfterFlush(code: number): void {
    process.stdout.write("", () => process.stderr.write("", () => process.exit(code)));
}

async function main(): Promise<void> {
    let code = 1;
    try {
        const markerIndex = process.argv.indexOf(TEST_HOST_CONFIG_MARKER);
        const raw = markerIndex >= 0 ? process.argv[markerIndex + 1] : undefined;
        if (!raw) throw new Error("Missing test host configuration.");
        const configuration = decodeHostConfiguration(raw);
        if (configuration.reporter === "json-lines") redirectGlobalConsoleToStderr();
        globalThis.test = createTestDescriptor;
        code = await run(configuration);
    } catch (error) {
        console.error(`Test host failed: ${errMessage(error)}`);
    }
    exitAfterFlush(code);
}
void main();
