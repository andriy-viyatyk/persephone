import { parseTestInstanceOptions, type TestInstanceOptions } from "../../ipc/test-host-protocol";

type Parsed = { options?: TestInstanceOptions; error?: unknown };
let parsed: Parsed | undefined;

function read(): Parsed {
    if (parsed) return parsed;
    try { parsed = { options: parseTestInstanceOptions(process.argv.slice(process.defaultApp ? 2 : 1)).options }; }
    catch (error) { parsed = { error }; }
    return parsed;
}

/** Parsed once on first use; throws the parse error (setupMainProcess reports it and exits). */
export function testInstanceOptions(): TestInstanceOptions | undefined {
    const result = read();
    if (result.error !== undefined) throw result.error;
    return result.options;
}

/** A test instance quits when its last window closes, whatever the profile's close-to-tray
 *  setting, so the runner's graceful `window.close` lets the app save its session and exit. */
export function isTestInstance(): boolean {
    const result = read();
    return result.options !== undefined || result.error !== undefined;
}
