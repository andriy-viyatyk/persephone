import { api } from "../../ipc/renderer/api";
import { settings } from "./settings";
import { ui } from "./ui";
import { errMessage } from "../../shared/utils";
import { t } from "../../shared/i18n/t";
import { isLinux } from "../../shared/platform";

/** Resolve and persist the configured terminal command; never accepts a board-supplied program. */
export async function resolveTerminalCommand(): Promise<string> {
    let command = settings.get<string>("terminal.command");
    if (!command) {
        command = await api.detectTerminal();
        if (command) settings.set("terminal.command", command);
    }
    return isLinux ? command : command || "powershell";
}

/** Open a terminal window rooted at `dirPath`, retaining the existing UI notification behavior. */
export async function openTerminalAt(dirPath: string): Promise<void> {
    try {
        await api.openTerminal(dirPath, await resolveTerminalCommand());
    } catch (err) {
        ui.notify(errMessage(err, t("api.failedToOpenTerminal")), "warning");
    }
}
