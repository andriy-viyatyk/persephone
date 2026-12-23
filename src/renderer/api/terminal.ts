import { api } from "../../ipc/renderer/api";
import { settings } from "./settings/settings";
import { ui } from "./ui";
import { errMessage } from "../../shared/utils";
import { t } from "../../shared/i18n/t";
import { capabilities } from "./capabilities/CapabilitiesClient";
import { boardRegistry } from "./boards/board-registry";
import { getPlatformFeature } from "../../shared/platform-features";

/** Resolve and persist the configured terminal command; never accepts a board-supplied program. */
export async function resolveTerminalCommand(): Promise<string> {
    let command = settings.get<string>("terminal.command");
    if (!command) {
        command = await api.detectTerminal();
        if (command) settings.set("terminal.command", command);
    }
    return command;
}

/** Open a terminal window rooted at `dirPath`, retaining the existing UI notification behavior. */
export async function openTerminalAt(dirPath: string): Promise<void> {
    if (settings.get("terminal.open-in") === "persephone") {
        await openBundledTerminalOrFallback(dirPath);
        return;
    }
    await openExternalTerminal(dirPath);
}

export function isOpenTerminalHereAvailable(): boolean {
    return settings.get("terminal.open-in") === "persephone" || getPlatformFeature("terminal.launch").available;
}

async function openBundledTerminalOrFallback(dirPath: string): Promise<void> {
    await boardRegistry.load();
    await capabilities.loadIndex();
    const terminal = boardRegistry.bundled().find((board) => board.enabled && board.id === "terminal");
    const provider = terminal && capabilities.boardOpenProvider(terminal.root, "terminal.session", 1);
    if (!terminal || !provider) {
        ui.notify(t("api.bundledTerminalUnavailableFallback"), "warning");
        await openExternalTerminal(dirPath);
        return;
    }
    try {
        const outcome = await capabilities.invokeOutcome("terminal.session", { cwd: dirPath }, { provider, version: 1 });
        const result = outcome.result;
        if (result && typeof result === "object" && "error" in result) {
            const error = (result as { error?: { message?: unknown } }).error;
            ui.notify(typeof error?.message === "string" ? error.message : t("api.failedToOpenTerminal"), "warning");
        }
    } catch (err) {
        if (err && typeof err === "object" && "code" in err && (err as { code?: unknown }).code === "no-handler") {
            ui.notify(t("api.bundledTerminalUnavailableFallback"), "warning");
            await openExternalTerminal(dirPath);
            return;
        }
        ui.notify(errMessage(err, t("api.failedToOpenTerminal")), "warning");
    }
}

async function openExternalTerminal(dirPath: string): Promise<void> {
    try {
        await api.openTerminal(dirPath, await resolveTerminalCommand());
    } catch (err) {
        ui.notify(errMessage(err, t("api.failedToOpenTerminal")), "warning");
    }
}
