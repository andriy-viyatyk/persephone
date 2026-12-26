import type { MessageKey } from "../../../shared/i18n/en";
import { isLinux } from "../../../shared/platform";

type Platform = "win32" | "linux";

interface PathSettingText {
    fieldLabelKey: MessageKey;
    emptyTextKey: MessageKey;
    removeLabelKey: MessageKey;
    dialog: { titleKey: MessageKey; filter?: { nameKey: MessageKey; extensions: readonly string[] } };
    /** Settings-file comment, "\n" separated. */
    comment: string;
    /** Settings-catalog row purpose. */
    purpose: string;
}

interface CommandSettingText {
    fieldLabelKey: MessageKey;
    emptyTextKey: MessageKey;
    comment: string;
    purpose: string;
    /** Settings-catalog section description. */
    sectionDescription: string;
    /** Section header help. */
    helpKey: MessageKey;
    /** Which control the section builds. */
    entry: "choice-list" | "command-text";
}

/** The per-platform text of the user-configurable external executables (Tor, VLC, terminal). */
export const EXTERNAL_EXECUTABLE_SETTINGS = {
    "tor.exe-path": {
        win32: {
            fieldLabelKey: "settings.torExeLabel",
            emptyTextKey: "settings.notConfiguredValue",
            removeLabelKey: "settings.removeTorExePath",
            dialog: { titleKey: "settings.selectTorExe", filter: { nameKey: "settings.executableFiles", extensions: ["exe"] } },
            comment: "Absolute path to tor.exe. Required for Browser (Tor) mode; empty disables it.\nGet it from the Tor Expert Bundle, or reuse the tor.exe inside a Tor Browser installation.",
            purpose: "The tor.exe path required for Browser (Tor) mode; empty disables it.",
        },
        linux: {
            fieldLabelKey: "settings.torExecutableLabel",
            emptyTextKey: "settings.autoDetect",
            removeLabelKey: "settings.removeTorExecutablePath",
            dialog: { titleKey: "settings.selectTorExecutable" },
            comment: "Tor executable path for Browser (Tor) mode; empty searches PATH for tor.\nUse a compatible Tor binary; it must support the configured SOCKS port and Tor readiness reporting.",
            purpose: "The Tor executable for Browser (Tor) mode; empty searches PATH for tor.",
        },
    },
    "vlc-path": {
        win32: {
            fieldLabelKey: "settings.vlcPathLabel",
            emptyTextKey: "settings.autoDetect",
            removeLabelKey: "settings.removeVlcPath",
            dialog: { titleKey: "settings.selectVlcExe", filter: { nameKey: "settings.executableFiles", extensions: ["exe"] } },
            comment: "Absolute path to vlc.exe, used for formats Chromium cannot decode (AVI, MKV, WMA).\nLeave empty to auto-detect C:\\Program Files\\VideoLAN\\VLC\\vlc.exe.",
            purpose: "The vlc.exe path used for formats Chromium cannot decode; empty enables auto-detection.",
        },
        linux: {
            fieldLabelKey: "settings.vlcExecutableLabel",
            emptyTextKey: "settings.autoDetect",
            removeLabelKey: "settings.removeVlcPath",
            dialog: { titleKey: "settings.selectVlcExecutable" },
            comment: "Path to the VLC executable used for formats Chromium cannot decode (AVI, MKV, WMA).\nLeave empty to search PATH for vlc.",
            purpose: "The VLC executable path for formats Chromium cannot decode; empty searches PATH for vlc.",
        },
    },
    "terminal.command": {
        win32: {
            fieldLabelKey: "settings.groupTitleTerminal",
            emptyTextKey: "settings.autoDetectTerminal",
            comment: "External terminal launched by \"Open Terminal here\".\nCommand name or absolute path — pwsh, powershell, cmd, or wt.\nLeave empty to auto-detect on first use (pwsh -> powershell -> cmd).",
            purpose: "External command for Open Terminal here when terminal.open-in is external; empty auto-detects pwsh, powershell, or cmd.",
            sectionDescription: "Choose the command used by Open Terminal here.",
            helpKey: "settings.terminalDescription",
            entry: "choice-list",
        },
        linux: {
            fieldLabelKey: "settings.groupTitleTerminal",
            emptyTextKey: "settings.autoDetect",
            comment: "External terminal launched by \"Open Terminal here\".\nExecutable name or absolute path only; use a wrapper script when extra arguments are needed.\nLeave empty to auto-detect an installed terminal on first use.",
            purpose: "External executable for Open Terminal here when terminal.open-in is external; empty detects the first installed terminal.",
            sectionDescription: "Choose the executable used by Open Terminal here.",
            helpKey: "settings.terminalLinuxDescription",
            entry: "command-text",
        },
    },
} as const satisfies {
    "tor.exe-path": Record<Platform, PathSettingText>;
    "vlc-path": Record<Platform, PathSettingText>;
    "terminal.command": Record<Platform, CommandSettingText>;
};

// The one platform ternary for these settings: this module is the renderer's platform-keyed text table.
const platformKey: Platform = isLinux ? "linux" : "win32";

export function externalExecutableSetting<K extends keyof typeof EXTERNAL_EXECUTABLE_SETTINGS>(
    id: K,
): (typeof EXTERNAL_EXECUTABLE_SETTINGS)[K][Platform] {
    return EXTERNAL_EXECUTABLE_SETTINGS[id][platformKey] as (typeof EXTERNAL_EXECUTABLE_SETTINGS)[K][Platform];
}
