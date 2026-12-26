// The permission rules of web pages (profile, Incognito and Tor sessions). No Electron import.
import type { BrowserPartition } from "../../shared/browser-partition";

export type BrowserPermissionKey =
    | "camera" | "microphone" | "geolocation" | "notifications" | "midi" | "midiSysex"
    | "clipboard-read" | "idle-detection" | "window-management" | "speaker-selection"
    | "mediaKeySystem"
    | `openExternal:${string}`;

/** The choices every profile has; only these are ever saved to `browser-permissions.json`. */
export const PROMPTABLE: ReadonlySet<BrowserPermissionKey> = new Set<BrowserPermissionKey>([
    "camera", "microphone", "geolocation", "notifications", "midi", "midiSysex",
    "clipboard-read", "idle-detection", "window-management", "speaker-selection",
]);

export type WebSessionKind = BrowserPartition["kind"];
export type WebPermissionRule = "grant" | "deny" | "saved" | "main-frame" | "file-access";

/** The one rule table of web pages: the permission check and the permission request both read it. */
export function webPermissionRule(kind: WebSessionKind, permission: string): WebPermissionRule {
    switch (permission) {
        case "fullscreen": case "pointerLock": case "clipboard-sanitized-write": return "grant";
        case "mediaKeySystem": return kind === "profile" ? "grant" : kind === "incognito" ? "saved" : "deny";
        case "notifications": return kind === "tor" ? "deny" : "saved";
        case "keyboardLock": return "main-frame";
        case "fileSystem": return "file-access";
        case "media": case "openExternal": return "saved";
        default: return PROMPTABLE.has(permission as BrowserPermissionKey) ? "saved" : "deny";
    }
}

/** The site choices a session of this kind has: the popover rows and the keys that can be asked for. */
export function offeredPermissionKeys(kind: WebSessionKind): ReadonlySet<BrowserPermissionKey> {
    const keys = new Set(PROMPTABLE);
    if (kind === "tor") keys.delete("notifications");
    if (kind === "incognito") keys.add("mediaKeySystem");
    return keys;
}

/**
 * Response headers that turn protected media off for a document. `Permissions-Policy`: the last member wins, so ours goes
 * last. `Feature-Policy` (first declaration wins) still applies when a site sends a `Permissions-Policy` that does not parse.
 */
export function withProtectedMediaOff(headers: Record<string, string[]>): Record<string, string[]> {
    const result = { ...headers };
    const take = (name: string): string[] => {
        const values: string[] = [];
        for (const key of Object.keys(result)) {
            if (key.toLowerCase() !== name.toLowerCase()) continue;
            values.push(...result[key]);
            delete result[key];
        }
        return values;
    };
    result["Permissions-Policy"] = [[...take("Permissions-Policy"), "encrypted-media=()"].join(", ")];
    result["Feature-Policy"] = [["encrypted-media 'none'", ...take("Feature-Policy")].join("; ")];
    return result;
}
