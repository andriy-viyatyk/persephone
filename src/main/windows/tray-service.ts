import { Menu, Tray } from "electron";
import { applicationProfileName } from "../app/application-profile";
import { getAssetPath } from "../core/utils";
import { isTestInstance } from "../test-mode/instance-options";
import { t } from "../../shared/i18n/t";
import { selectPlatformBackend } from "../../shared/platform-backend";
import { platformFeatureSupport } from "../../shared/platform-features";
import { WindowsTrayBackend } from "./tray-service-windows";
import { LinuxTrayBackend } from "./tray-service-linux";

/** One platform's answer to "can a hidden last window be reached from the tray". */
export interface TrayBackend {
    /** The tray exists and the platform can show it right now. */
    available(): boolean;
    onTrayCreated(): void;
    /** Windows rethrows (a missing tray there is a defect); Linux records it and carries on. */
    onTrayCreateFailed(error: unknown): void;
    /** Start a probe or join the running one; resolves immediately where nothing is probed. */
    refresh(): Promise<void>;
    /** The probe still running, if any: a close decision waits for it. */
    readonly pending: Promise<void> | undefined;
}

/** What the service needs from the rest of main; supplied by `main-services.ts` (keeps this module a leaf). */
export interface TrayHost {
    anyVisible(): boolean;
    hideWindows(): void;
    showWindows(): void;
    /** Tray -> Quit: mark the app as quitting, then quit. */
    requestQuit(): void;
    audioCaptureCount(): number;
    subscribeAudioCaptureCount(listener: () => void): () => void;
}

/** Owns the Tray, the Linux host probe result and the single answer to "can the last window hide to the tray". */
export class TrayService {
    private readonly supported = platformFeatureSupport("desktop.tray") !== "no";
    private readonly backend = selectPlatformBackend<TrayBackend>("desktop.tray", {
        win32: () => new WindowsTrayBackend(),
        linux: () => new LinuxTrayBackend(),
    });
    private tray: Tray | null = null;
    private host: TrayHost | undefined;
    private unsubscribeAudioCaptureCount: (() => void) | undefined;

    start(host: TrayHost): void {
        if (!this.supported) return;
        this.host = host;
        if (!this.tray) {
            try {
                this.tray = new Tray(getAssetPath("icon.png"));
                this.backend.onTrayCreated();
            } catch (error) {
                this.backend.onTrayCreateFailed(error);
                return;
            }
        }
        this.unsubscribeAudioCaptureCount?.();
        this.unsubscribeAudioCaptureCount = host.subscribeAudioCaptureCount(() => this.rebuildMenu());
        this.rebuildMenu();
        this.tray.on("click", () => {
            if (host.anyVisible()) host.hideWindows(); else host.showWindows();
        });
        void this.backend.refresh();
    }

    rebuildMenu(): void {
        const { tray, host } = this;
        if (!tray || !host) return;
        const contextMenu = Menu.buildFromTemplate([
            { label: t("main.trayShowApp"), click: () => host.showWindows() },
            { label: t("main.trayQuit"), click: () => host.requestQuit() },
        ]);
        const profile = applicationProfileName();
        const captureActive = host.audioCaptureCount() > 0;
        tray.setToolTip(`Persephone${profile ? ` — ${profile}` : ""}${captureActive ? ` — ${t("shell.audioCaptureActive")}` : ""}`);
        tray.setContextMenu(contextMenu);
    }

    /** Close-to-tray needs a reachable tray: the one resolved answer for the settings row and the close decision. */
    closeToTrayAvailable(): boolean { return this.supported && this.backend.available(); }

    /** False when a hidden window could not be brought back (no reachable tray). */
    mayHideLastWindow(): boolean { return !(this.supported && !this.backend.available()); }

    /** Called when the last normal window starts closing: re-check the tray host. Never in test instances. */
    refreshForClose(): void {
        if (!this.supported || isTestInstance()) return;
        void this.backend.refresh();
    }

    /** What happens to the last normal window once the renderer has answered. Waits for a pending probe. */
    async resolveLastWindowClose(canQuit: boolean): Promise<"hide" | "quit"> {
        if (this.supported) await this.backend.pending;
        const strandsApp = !this.mayHideLastWindow();
        return canQuit || strandsApp ? "quit" : "hide";
    }
}

export const trayService = new TrayService();
