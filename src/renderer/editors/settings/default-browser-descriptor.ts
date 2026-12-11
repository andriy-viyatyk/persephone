import type { MessageKey } from "../../../shared/i18n/en";
import { supportedPlatform, type SupportedPlatform } from "../../../shared/platform";

export interface DefaultBrowserDescriptor {
    readonly helpKey: MessageKey;
    /** English text for the settings catalog (agents and `$help`). */
    readonly catalogDescription: string;
    readonly registeredStatusKey: MessageKey;
    /** Status line while another browser is default; absent when the platform has no such state. */
    readonly notRegisteredStatusKey?: MessageKey;
    readonly registerKey: MessageKey;
    /** Button offered while registered (re-apply the selection). */
    readonly reapplyKey?: MessageKey;
    /** Button that opens the OS default-apps page. */
    readonly systemSettingsKey?: MessageKey;
}

const DESCRIPTORS: Partial<Record<SupportedPlatform, DefaultBrowserDescriptor>> = {
    win32: {
        helpKey: "settings.defaultBrowserDescription",
        catalogDescription: "Register Persephone as a Windows default browser and inspect registration status.",
        registeredStatusKey: "settings.defaultBrowserRegistered",
        registerKey: "settings.registerDefaultBrowser",
        systemSettingsKey: "settings.openWindowsDefaultApps",
    },
    linux: {
        helpKey: "settings.defaultBrowserLinuxDescription",
        catalogDescription: "Set Persephone as the Linux default browser for HTTP, HTTPS and HTML, inspect current selection, or remove its handler.",
        registeredStatusKey: "settings.defaultBrowserSelected",
        notRegisteredStatusKey: "settings.defaultBrowserNotSelected",
        registerKey: "settings.setDefaultBrowser",
        reapplyKey: "settings.setDefaultBrowser",
    },
};

/** The wording for this platform; undefined where the feature does not exist (the section is hidden there). */
export function defaultBrowserDescriptor(): DefaultBrowserDescriptor | undefined {
    return supportedPlatform ? DESCRIPTORS[supportedPlatform] : undefined;
}
