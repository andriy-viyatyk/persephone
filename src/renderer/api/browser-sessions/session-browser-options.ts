import { codedError } from "../../../shared/coded-error";
import type { BrowserSessionProfile } from "../../../shared/browser-session/browser-session-types";
import type { BrowserNewOptions } from "../../editors/browser/BrowserEditor";
import { browserProfiles } from "../browser-profiles";
import { settings } from "../settings/settings";

/**
 * The browser page options for a board browser session profile: the session page and "Open in browser tab" both use it.
 * An unknown named profile is refused (`profile-unknown`).
 */
export function sessionBrowserOptions(profile: BrowserSessionProfile, url: string): BrowserNewOptions {
    if (profile.kind === "private") return { incognito: true, url };
    if (profile.kind === "tor") return { tor: true, url };
    if (profile.name !== undefined && !browserProfiles.list().some((entry) => entry.name === profile.name)) {
        throw codedError("profile-unknown", `Unknown browser profile "${profile.name}".`);
    }
    const name = profile.name ?? (settings.get("browser-default-profile") || undefined);
    return { url, ...(name ? { profileName: name } : {}) };
}
