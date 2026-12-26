import { applicationProfileName } from "../app/application-profile";
import { t } from "../../shared/i18n/t";
import { selectPlatformBackend } from "../../shared/platform-backend";
import { createWindowsBrowserRegistration } from "./browser-registration-windows";
import { createLinuxBrowserRegistration } from "./browser-registration-linux";

/** One OS's way of making Persephone a default browser handler. */
export interface BrowserRegistrationBackend {
    register(): Promise<void>;
    unregister(): Promise<void>;
    /** Windows: registered in HKCU. Linux: the selected default browser. */
    isRegistered(): Promise<boolean>;
    /** Opens the OS default-apps page. Linux has none (no-op); the settings view hides the button there. */
    openDefaultAppsSettings(): void;
}

const backend = selectPlatformBackend<BrowserRegistrationBackend>("desktop.defaultBrowser", {
    win32: createWindowsBrowserRegistration,
    linux: createLinuxBrowserRegistration,
});

/** Registration is a machine-wide change; only the default Persephone instance may make it. */
function assertDefaultProfile(): void {
    if (applicationProfileName()) throw new Error(t("settings.profileBrowserRegistration"));
}

export async function registerAsDefaultBrowser(): Promise<void> {
    assertDefaultProfile();
    return backend.register();
}

export async function unregisterAsDefaultBrowser(): Promise<void> {
    assertDefaultProfile();
    return backend.unregister();
}

// async: the unsupported backend throws synchronously; wrapping gives callers a rejection.
export async function isRegisteredAsDefaultBrowser(): Promise<boolean> {
    return backend.isRegistered();
}

export function openDefaultAppsSettings(): void {
    backend.openDefaultAppsSettings();
}
