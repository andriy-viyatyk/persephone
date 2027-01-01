import { BrowserChannel, type BrowserPermissionDecisionEntry } from "../../ipc/browser-ipc";
import type { BrowserNetwork } from "../../ipc/browser-network-ipc";
import { getPartitionString, sameProfileStorage } from "../../shared/browser-partition";
import type { BrowserProfile } from "./settings/settings-schema";
import { flushSettingsSave, settings } from "./settings/settings";

const { ipcRenderer } = require("electron");

async function deleteSearchHistory(name: string): Promise<void> {
    // Imported on use: the browser editor's code stays lazy.
    const { searchHistoryManager } = await import("../editors/browser/browser-search-history");
    await searchHistoryManager.delete(name);
}

interface IBrowserProfiles {
    list(): BrowserProfile[];
    /** "" is the built-in default profile, which always exists. */
    exists(name: string): boolean;
    /** True when the profile's data folder is also another profile's, so deleting it must keep the data. */
    sharesData(name: string): boolean;
    canAdd(name: string): boolean;
    add(name: string, color: string): void;
    remove(name: string): Promise<void>;
    setDefault(name: string): void;
    setColor(name: string, color: string): void;
    setBookmarksFile(name: string, path: string | undefined): void;
    setNetwork(name: string, network: BrowserNetwork): void;
    clearData(profileName: string): Promise<void>;
    listPermissionDecisions(name: string): Promise<BrowserPermissionDecisionEntry[]>;
    removePermissionDecision(name: string, entry: BrowserPermissionDecisionEntry): Promise<boolean>;
    clearPermissionDecisions(name: string): Promise<boolean>;
}

export const browserProfiles: IBrowserProfiles = {
    list(): BrowserProfile[] {
        return settings.get("browser-profiles");
    },

    exists(name: string): boolean {
        return !name || settings.get("browser-profiles").some((profile) => profile.name === name);
    },

    sharesData(name: string): boolean {
        return ["", ...settings.get("browser-profiles").map((profile) => profile.name)]
            .some((other) => other !== name && sameProfileStorage(name, other));
    },

    canAdd(name: string): boolean {
        const trimmed = name.trim();
        // A name with a slash is not one folder, and "default" is the built-in profile's folder.
        return trimmed.length > 0 && !/[/\\]/.test(trimmed) && !sameProfileStorage(trimmed, "")
            && !settings.get("browser-profiles").some((profile) => profile.name.toLowerCase() === trimmed.toLowerCase());
    },

    add(name: string, color: string): void {
        const trimmedName = name.trim();
        settings.set("browser-profiles", [...settings.get("browser-profiles"), { name: trimmedName, color }]);
    },

    async remove(name: string): Promise<void> {
        const partition = getPartitionString(name, false);
        const shared = browserProfiles.sharesData(name);
        // First, while the entry is there: a failure leaves the profile as it was.
        if (!shared) await ipcRenderer.invoke(BrowserChannel.clearProfileData, partition);
        // The open pages of the profile stop on this change, in every window.
        settings.set("browser-profiles", settings.get("browser-profiles").filter((profile) => profile.name !== name));
        if (settings.get("browser-default-profile") === name) settings.set("browser-default-profile", "");
        if (shared) return;
        // Main waits for the stopped pages to go, then empties what they wrote meanwhile. Asked before anything is
        // awaited: the page of a new profile with this name asks main for its route later, and so waits for the end.
        const emptied = ipcRenderer.invoke(BrowserChannel.clearProfileData, partition, true);
        try {
            await Promise.all([emptied, flushSettingsSave()]);
        } finally {
            await deleteSearchHistory(name);
        }
    },

    setDefault(name: string): void {
        settings.set("browser-default-profile", settings.get("browser-default-profile") === name ? "" : name);
    },

    setColor(name: string, color: string): void {
        settings.set("browser-profiles", settings.get("browser-profiles").map((profile) => profile.name === name ? { ...profile, color } : profile));
    },

    setBookmarksFile(name: string, path: string | undefined): void {
        settings.set("browser-profiles", settings.get("browser-profiles").map((profile) => profile.name === name ? { ...profile, bookmarksFile: path } : profile));
    },

    setNetwork(name: string, network: BrowserNetwork): void {
        settings.set("browser-profiles", settings.get("browser-profiles").map((profile) => profile.name === name ? { ...profile, network } : profile));
    },

    async clearData(profileName: string): Promise<void> {
        await ipcRenderer.invoke(BrowserChannel.clearProfileData, getPartitionString(profileName, false));
        await deleteSearchHistory(profileName);
    },

    listPermissionDecisions(name: string): Promise<BrowserPermissionDecisionEntry[]> {
        return ipcRenderer.invoke(BrowserChannel.listPermissionDecisions, name || "default");
    },

    removePermissionDecision(name: string, entry: BrowserPermissionDecisionEntry): Promise<boolean> {
        return ipcRenderer.invoke(BrowserChannel.removePermissionDecision, {
            profileName: name || "default", origin: entry.origin, permission: entry.permission,
        });
    },

    clearPermissionDecisions(name: string): Promise<boolean> {
        return ipcRenderer.invoke(BrowserChannel.clearPermissionDecisions, name || "default");
    },
};
