import { app, net } from "electron";
import { electronStore } from "../storage/e-store";
import { openWindows } from "../windows/open-windows";
import { ReleaseInfo, RuntimeVersions, UpdateCheckResult } from "../../ipc/api-param-types";
import { compareVersions } from "../../shared/version-utils";
import { supportedPlatform } from "../../shared/platform";
import { selectUpdateAssetUrl } from "../../shared/update-asset-policy";
import { errMessage } from "../../shared/utils";
import { applicationProfileName } from "./application-profile";
import { getUpdateCheckSource } from "../test-mode/update-check";

// `parseVersion` / `compareVersions` now live in the shared module so the renderer
// (published-boards catalog) can use the same compare without pulling this module's
// electron / e-store / open-windows imports into the renderer bundle.
export { compareVersions } from "../../shared/version-utils";

const GITHUB_API_URL = "https://api.github.com/repos/andriy-viyatyk/persephone/releases/latest";
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours
const FIRST_CHECK_DELAY_MS = 5000;
/** How often a running app looks whether a check is due; also the retry pace after a failure. */
const CHECK_LOOK_INTERVAL_MS = 60 * 60 * 1000;

const STORE_KEYS = {
    lastCheckTime: "version-check-lastTime",
    lastNotifiedVersion: "version-check-lastNotified",
};

/** `answered` is false when the release source gave no usable answer, so the check does not count. */
type LatestRelease =
    | { answered: false }
    | { answered: true; release: ReleaseInfo | null };

async function fetchLatestRelease(): Promise<LatestRelease> {
    const source = getUpdateCheckSource();
    const url = source.mode === "app" ? GITHUB_API_URL : source.url;
    if (!url) return { answered: false };

    try {
        const response = await net.fetch(url, {
            headers: {
                "Accept": "application/vnd.github.v3+json",
                "User-Agent": "persephone",
            },
        });

        if (!response.ok) {
            return { answered: false };
        }

        const data = await response.json();

        if (data.prerelease) {
            return { answered: true, release: null };
        }
        if (typeof data.tag_name !== "string") {
            return { answered: false };
        }

        const release: ReleaseInfo = {
            tagName: data.tag_name,
            version: data.tag_name.replace(/^v/, ""),
            htmlUrl: data.html_url,
            downloadUrl: selectUpdateAssetUrl(data.assets, supportedPlatform, Boolean(process.env.APPIMAGE)),
            publishedAt: data.published_at,
            body: data.body || "",
        };
        return { answered: true, release };
    } catch {
        return { answered: false };
    }
}

function broadcastUpdateAvailable(result: UpdateCheckResult): void {
    openWindows.send("eUpdateAvailable", result);
}

export async function checkForUpdates(force = false): Promise<UpdateCheckResult> {
    const currentVersion = app.getVersion();

    const result: UpdateCheckResult = {
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        releaseInfo: null,
    };

    if (!force) {
        const lastCheckTime = electronStore.get<number>(STORE_KEYS.lastCheckTime, 0);
        const elapsed = Date.now() - lastCheckTime;

        // A negative value means the clock was set back; that must not stop the checks.
        if (elapsed >= 0 && elapsed < CHECK_INTERVAL_MS) {
            return result;
        }
    }

    const latest = await fetchLatestRelease();

    if (!latest.answered) {
        return result;
    }
    electronStore.set(STORE_KEYS.lastCheckTime, Date.now());

    const releaseInfo = latest.release;
    if (!releaseInfo) {
        return result;
    }

    result.latestVersion = releaseInfo.version;
    result.releaseInfo = releaseInfo;

    const comparison = compareVersions(currentVersion, releaseInfo.version);
    result.updateAvailable = comparison > 0;

    if (result.updateAvailable) {
        const lastNotifiedVersion = electronStore.get<string>(STORE_KEYS.lastNotifiedVersion);

        if (lastNotifiedVersion !== releaseInfo.version) {
            electronStore.set(STORE_KEYS.lastNotifiedVersion, releaseInfo.version);
            broadcastUpdateAvailable(result);
        }
    }

    return result;
}

let firstCheck: ReturnType<typeof setTimeout> | undefined;
let repeatedCheck: ReturnType<typeof setInterval> | undefined;

/** A named profile does not check, so that one machine announces a version once. */
function updateChecksEnabled(): boolean {
    const source = getUpdateCheckSource();
    return source.mode === "app" ? !applicationProfileName() : Boolean(source.url);
}

function runScheduledCheck(): void {
    checkForUpdates().catch((error: unknown) => {
        console.warn(`Update check failed: ${errMessage(error)}`);
    });
}

export function startUpdateChecks(): void {
    if (firstCheck || !updateChecksEnabled()) return;
    firstCheck = setTimeout(() => {
        runScheduledCheck();
        repeatedCheck = setInterval(runScheduledCheck, CHECK_LOOK_INTERVAL_MS);
    }, FIRST_CHECK_DELAY_MS);
}

export function stopUpdateChecks(): void {
    clearTimeout(firstCheck);
    clearInterval(repeatedCheck);
    firstCheck = undefined;
    repeatedCheck = undefined;
}

export function getAppVersion(): string {
    return app.getVersion();
}

export function getRuntimeVersions(): RuntimeVersions {
    return {
        electron: process.versions.electron,
        node: process.versions.node,
        chrome: process.versions.chrome,
    };
}

export const versionService = {
    checkForUpdates,
    startUpdateChecks,
    stopUpdateChecks,
    getAppVersion,
    getRuntimeVersions,
    compareVersions,
};
