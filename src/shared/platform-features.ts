import { platform as rawPlatform, supportedPlatform } from "./platform";
import { englishMessage, t } from "./i18n/t";

export type PlatformFeatureId =
    | "terminal.launch"
    | "desktop.fileAssociations"
    | "desktop.defaultBrowser"
    | "desktop.boardShortcut"
    | "screen.snip"
    | "memory.mnemeSidecar"
    | "desktop.virtualPlacement"
    | "browser.windowsSso"
    | "media.vlcAutoDetect"
    | "desktop.tray"
    | "desktop.closeToTray"
    | "clipboard.files"
    | "clipboard.history"
    | "desktop.fileDragOut"
    | "audio.computerCapture"
    | "audio.computerCancellation"
    | "speech.windowsVoiceTyping";
export type PlatformReasonMessage =
    | { key: "common.notAvailableOnPlatform"; params: { platform: string } }
    | { key: "settings.cancellationUnverifiedLinux"; params?: undefined };
export type FeatureAvailability =
    | { available: true }
    | { available: false; reason: string; reasonMessage: PlatformReasonMessage };
type PlatformSlot = "win32" | "linux" | "darwin" | "unsupported";
export type PlatformFeatureRuntimeAvailability = Partial<Record<"desktop.tray" | "desktop.closeToTray", boolean>>;

const featureAvailability: Record<PlatformFeatureId, Record<PlatformSlot, boolean>> = {
    "terminal.launch": { win32: true, linux: true, darwin: false, unsupported: false },
    "desktop.fileAssociations": { win32: true, linux: false, darwin: false, unsupported: false },
    "desktop.defaultBrowser": { win32: true, linux: true, darwin: false, unsupported: false },
    "desktop.boardShortcut": { win32: true, linux: true, darwin: false, unsupported: false },
    "screen.snip": { win32: true, linux: true, darwin: false, unsupported: false },
    "memory.mnemeSidecar": { win32: true, linux: true, darwin: false, unsupported: false },
    "desktop.virtualPlacement": { win32: true, linux: false, darwin: false, unsupported: false },
    "browser.windowsSso": { win32: true, linux: false, darwin: false, unsupported: false },
    "media.vlcAutoDetect": { win32: true, linux: true, darwin: false, unsupported: false },
    "desktop.tray": { win32: true, linux: false, darwin: false, unsupported: false },
    "desktop.closeToTray": { win32: true, linux: false, darwin: false, unsupported: false },
    "clipboard.files": { win32: true, linux: true, darwin: false, unsupported: false },
    "clipboard.history": { win32: true, linux: false, darwin: false, unsupported: false },
    "desktop.fileDragOut": { win32: true, linux: true, darwin: false, unsupported: false },
    "audio.computerCapture": { win32: true, linux: true, darwin: false, unsupported: false },
    "audio.computerCancellation": { win32: true, linux: false, darwin: false, unsupported: false },
    "speech.windowsVoiceTyping": { win32: true, linux: false, darwin: false, unsupported: false },
};

const platformNames: Record<Exclude<PlatformSlot, "unsupported">, string> = {
    win32: "Windows",
    linux: "Linux",
    darwin: "macOS",
};

function unavailable(reasonMessage: PlatformReasonMessage): FeatureAvailability {
    return { available: false, reason: englishReason(reasonMessage), reasonMessage };
}

function englishReason(message: PlatformReasonMessage): string {
    return message.key === "common.notAvailableOnPlatform"
        ? englishMessage(message.key, message.params)
        : englishMessage(message.key);
}

/** The reason as UI copy in the active language; `reason` stays English for agents and logs. */
export function translatedUnavailableReason(feature: { reasonMessage: PlatformReasonMessage }): string {
    const message = feature.reasonMessage;
    return message.key === "common.notAvailableOnPlatform" ? t(message.key, message.params) : t(message.key);
}

function unavailableReason(platform: PlatformSlot): FeatureAvailability {
    const name = platform === "unsupported" ? rawPlatform : platformNames[platform];
    return unavailable({ key: "common.notAvailableOnPlatform", params: { platform: name } });
}

/** Read platform availability, with optional runtime discovery for tray features. */
export function getPlatformFeature(
    id: PlatformFeatureId,
    runtimeAvailability?: PlatformFeatureRuntimeAvailability,
): FeatureAvailability {
    const currentPlatform: PlatformSlot = supportedPlatform ?? "unsupported";
    if (currentPlatform === "linux" && (id === "desktop.tray" || id === "desktop.closeToTray")
        && runtimeAvailability?.[id] === true) return { available: true };
    if (featureAvailability[id][currentPlatform]) return { available: true };
    if (id === "audio.computerCancellation" && currentPlatform === "linux") {
        return unavailable({ key: "settings.cancellationUnverifiedLinux" });
    }
    return unavailableReason(currentPlatform);
}
