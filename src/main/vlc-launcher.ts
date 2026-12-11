import { launchDetached, resolveExternalExecutable, type ExternalExecutableSpec } from "./external-executable";

const VLC_NOT_FOUND_MESSAGE = "VLC not found. Please set the VLC path in Settings → Video Player.";
const VLC_SPEC: ExternalExecutableSpec = {
    linuxNames: ["vlc"],
    windowsPaths: ["C:\\Program Files\\VideoLAN\\VLC\\vlc.exe", "C:\\Program Files (x86)\\VideoLAN\\VLC\\vlc.exe"],
    autoDetectFeature: "media.vlcAutoDetect",
};

export function openInVlc(url: string, configuredPath?: string): Promise<void> {
    const resolved = resolveExternalExecutable(VLC_SPEC, configuredPath ?? "");
    if (!resolved.found) return Promise.reject(new Error(VLC_NOT_FOUND_MESSAGE));
    return launchDetached(resolved.executable, [url]);
}
