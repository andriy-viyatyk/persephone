import { app } from "electron";
import { isLinux } from "../../shared/platform";

/**
 * A WebAssembly read or write outside its memory must end in a `RuntimeError` that the code can catch. V8 gets it from
 * a memory fault, and on Linux Electron passes that fault to V8 only while `crashReporter` runs. Without it the fault
 * kills the renderer: a damaged archive closed the whole window. The reporter writes memory dumps to disk, which can
 * hold document text, so V8 checks the bounds itself instead. Flags the user passed are kept.
 */
export function enforceWasmBoundsOnLinux(): void {
    if (!isLinux) return;
    const passed = app.commandLine.getSwitchValue("js-flags");
    app.commandLine.appendSwitch("js-flags", [passed, "--wasm-enforce-bounds-checks"].filter(Boolean).join(" "));
}
