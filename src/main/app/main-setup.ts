/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { app, components, dialog } from "electron";
import { controller } from "../../ipc/main/controller";
import { SERVICE_QUIT_GATE_TIMEOUT_MS } from "../../ipc/module-service-channels";
import { errMessage } from "../../shared/utils";
import { moduleServiceSupervisor } from "../module-service/module-service-supervisor";
import { handleSecondInstance, receiveLaunch } from "./launch-dispatch";
import { secondInstanceCommandLine } from "./launch-inputs";
import { drainMainWrites, mainDisposers, startMainServices } from "./main-services";
import { appLifecycle } from "./app-lifecycle";
import { hasTestInstanceOptions, stripTestInstanceOptions } from "../../ipc/test-host-protocol";
import { isTestInstance, testInstanceOptions } from "../test-mode/instance-options";
import { desktopPlacement } from "../test-mode/desktop-placement";
import { configureTestModeMcp, startTestModeMcp } from "../test-mode/mcp";
import { configureTestModeLog } from "../test-mode/TestModeLog";
import { installTestCertificateTrust } from "../test-mode/certificates";
import { installTestModeMediaCapture } from "../test-mode/media-capture";
import { redirectTestInstanceLocalAppData } from "../test-mode/local-app-data";
import { installClientCertificatePolicy } from "../network/client-certificate-policy";
import { enforceWasmBoundsOnLinux } from "../os/linux-wasm-bounds";

/**
 * A SIGTERM sent to the whole process group (`systemctl stop`, session logout, `pkill`) kills the
 * GPU process and the zygote while the quit flow below is still running. Chromium then relaunches
 * the GPU process, every launch fails, it runs out of fallback modes and aborts the browser with
 * "GPU process isn't usable. Goodbye." (SIGILL core dump, US-2242). Lifting the crash limit once
 * quitting has started stops that abort; Chromium reads the switch at crash time. It stays off
 * while running, where the limit is what moves a broken GPU driver to software rendering.
 */
function liftGpuCrashLimitForQuit(): void {
    if (app.commandLine.hasSwitch("disable-gpu-process-crash-limit")) return;
    app.commandLine.appendSwitch("disable-gpu-process-crash-limit");
    gpuCrashLimitLifted = true;
}

let gpuCrashLimitLifted = false;

/** A switch the user passed stays. */
function restoreGpuCrashLimit(): void {
    if (!gpuCrashLimitLifted) return;
    app.commandLine.removeSwitch("disable-gpu-process-crash-limit");
    gpuCrashLimitLifted = false;
}

/**
 * DNS prefetch resolves names with the computer's own resolver, also for a page behind Tor or a proxy. Chrome checks the
 * proxy first; Electron does not. This setting is only the default of a document; the browser sessions' preload
 * (`preload-dns-opt-out`) covers a page that turns it on again. A value the user passed is kept.
 */
function disableDnsPrefetch(): void {
    const passed = app.commandLine.getSwitchValue("blink-settings");
    app.commandLine.appendSwitch("blink-settings", [passed, "dnsPrefetchingEnabled=false"].filter(Boolean).join(","));
}

/** No new message text: the product name, the service name and the error. */
function failStartup(error: unknown): void {
    console.error(error);
    if (!isTestInstance()) dialog.showErrorBox("Persephone", errMessage(error));
    app.exit(1);
}

export function setupMainProcess(): void {
    app.on("before-quit", () => {
        appLifecycle.beginQuit();
        liftGpuCrashLimitForQuit();
    });
    appLifecycle.onQuitCancelled(restoreGpuCrashLimit);
    let testInstance: ReturnType<typeof testInstanceOptions>;
    try { testInstance = testInstanceOptions(); }
    catch (error) { console.error(error); app.exit(1); return; }
    disableDnsPrefetch();
    enforceWasmBoundsOnLinux();
    installTestModeMediaCapture();
    redirectTestInstanceLocalAppData();
    configureTestModeMcp(testInstance);
    configureTestModeLog(testInstance?.logDirectory);
    desktopPlacement.configure(testInstance?.desktop);
    installTestCertificateTrust();
    try {
        void startMainServices("setup-before-certificate");

        installClientCertificatePolicy();

        void startMainServices("setup-after-certificate-before-ipc");
        controller.init();
        void startMainServices("setup-after-ipc");
    } catch (error) {
        failStartup(error);
        return;
    }

    app.on("ready", async () => {
        // Ensure Widevine CDM is available (Castlabs Electron downloads it automatically).
        try {
            await components.whenReady();
            console.log("Widevine CDM ready:", components.status());
        } catch (error: unknown) {
            console.warn("Widevine CDM initialization failed:", error);
        }

        try {
            await startMainServices("ready");
        } catch (error) {
            failStartup(error);
            return;
        }
        appLifecycle.markStarted();
        try { await startTestModeMcp(); }
        catch (error: unknown) { console.error("Test MCP bind failed:", error); app.exit(1); }
    });

    app.on("will-quit", (event) => {
        if (appLifecycle.isDisposed) return;
        event.preventDefault();
        if (appLifecycle.isDisposing) return;
        void appLifecycle.dispose(mainDisposers(), drainMainWrites, SERVICE_QUIT_GATE_TIMEOUT_MS).finally(() => {
            // Re-enter Electron's quit flow even when disposal timed out or failed.
            try {
                moduleServiceSupervisor.forceKillAllSync();
            } catch (error: unknown) {
                console.warn(`Module service force-kill failed: ${errMessage(error)}`);
            }
            app.quit();
        });
    });

    app.on("window-all-closed", () => {
        if (process.platform !== "darwin") {
            app.quit();
        }
    });

    app.on("second-instance", (_event, commandLine, workingDirectory, data) => {
        const argv = secondInstanceCommandLine(commandLine, data);
        if (hasTestInstanceOptions(argv)) return;
        receiveLaunch(() => handleSecondInstance(stripTestInstanceOptions(argv), workingDirectory));
    });
}
