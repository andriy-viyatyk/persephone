import { isWindows } from "../../shared/platform";
import { errMessage } from "../../shared/utils";

const ASFW_ANY = 0xFFFFFFFF;

/** Let the next program that asks take the foreground. Only works while Persephone may do so itself. */
export function allowForegroundHandover(): void {
    if (!isWindows) return;
    try {
        const koffi = require("koffi") as typeof import("koffi");
        koffi.load("user32.dll").func("int __stdcall AllowSetForegroundWindow(uint32_t dwProcessId)")(ASFW_ANY);
    } catch (error: unknown) {
        console.warn("Could not hand over the foreground: " + errMessage(error));
    }
}
