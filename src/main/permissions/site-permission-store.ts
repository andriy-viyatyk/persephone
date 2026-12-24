import type { Session } from "electron";
import type { BrowserSitePermissionKey } from "../../ipc/browser-ipc";
import { JsonFileStore } from "../storage/json-file-store";
import { partitionOf, webSessionKind } from "../browser/session-partitions";
import { isPrivatePageSession, onPrivateSessionEnded } from "../browser/private-session";
import { offeredPermissionKeys, PROMPTABLE, type BrowserPermissionKey } from "./web-permission-rules";
import { profileStorageKey } from "../../shared/browser-partition";

export type { BrowserPermissionKey };
export type PermissionDecision = "allow" | "block";
export interface SitePermissionEntry {
    key: BrowserSitePermissionKey;
    decision: PermissionDecision | undefined;
}

type PermissionStoreData = { version: 1; profiles: Record<string, Record<string, Record<string, PermissionDecision>>> };

export const EXTERNAL_SCHEMES = new Set(["http", "https", "mailto", "tel"]);
/** 80 name characters (the longest the permission endpoints accepted) × 9 (a 3-byte character as three %XX). */
const PROFILE_KEY_MAX_LENGTH = 80 * 9;

export function normalizeOrigin(value: string | undefined): string | undefined {
    if (!value) return undefined;
    try {
        const url = new URL(value);
        return (url.protocol === "http:" || url.protocol === "https:") && url.origin !== "null" ? url.origin : undefined;
    } catch { return undefined; }
}

function isSafeProfileName(profile: string): boolean {
    return profile.length <= PROFILE_KEY_MAX_LENGTH
        && !/[\\/]/.test(profile)
        && !Array.from(profile).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127);
}

/** The key a saved profile's decisions are filed under; undefined when they cannot be saved. */
function savedKey(profileName: string): string | undefined {
    const key = profileStorageKey(profileName);
    return key !== undefined && key.length <= PROFILE_KEY_MAX_LENGTH ? key : undefined;
}

function sanitizePermissionStore(raw: unknown): PermissionStoreData | null {
    if (!raw || typeof raw !== "object" || (raw as PermissionStoreData).version !== 1
        || !(raw as PermissionStoreData).profiles || typeof (raw as PermissionStoreData).profiles !== "object") return null;
    const profiles = Object.create(null) as PermissionStoreData["profiles"];
    for (const [profile, origins] of Object.entries((raw as PermissionStoreData).profiles)) {
        if (!profile || !isSafeProfileName(profile) || !origins || typeof origins !== "object") continue;
        const validOrigins = Object.create(null) as PermissionStoreData["profiles"][string];
        for (const [origin, permissions] of Object.entries(origins)) {
            if (normalizeOrigin(origin) !== origin || !permissions || typeof permissions !== "object") continue;
            const validPermissions = Object.create(null) as Record<string, PermissionDecision>;
            for (const [key, decision] of Object.entries(permissions)) {
                const supportedKey = PROMPTABLE.has(key as BrowserPermissionKey)
                    || Array.from(EXTERNAL_SCHEMES).some((scheme) => key === `openExternal:${scheme}`);
                if (supportedKey && (decision === "allow" || decision === "block")) validPermissions[key] = decision;
            }
            if (Object.keys(validPermissions).length) validOrigins[origin] = validPermissions;
        }
        if (Object.keys(validOrigins).length) profiles[profile] = validOrigins;
    }
    return { version: 1, profiles };
}

function isSitePermissionKey(key: string): key is BrowserPermissionKey {
    if (key === "mediaKeySystem" || PROMPTABLE.has(key as BrowserPermissionKey)) return true;
    const match = /^openExternal:([a-z][a-z0-9+.-]*)$/.exec(key);
    return Boolean(match && EXTERNAL_SCHEMES.has(match[1]));
}

function storageKey(origin: string, key: BrowserPermissionKey): string { return `${origin}\u0000${key}`; }

export class SitePermissionStore {
    private readonly permissionStore = new JsonFileStore<PermissionStoreData>("browser-permissions.json", {
        validate: sanitizePermissionStore,
        defaultValue: () => ({ version: 1, profiles: Object.create(null) as PermissionStoreData["profiles"] }),
        onSaveError: "warn",
        notice: "main.dataResetSitePermissions",
    });
    private readonly privateDecisions = new WeakMap<Session, Map<string, PermissionDecision>>();
    private readonly store: PermissionStoreData = { version: 1, profiles: Object.create(null) as PermissionStoreData["profiles"] };
    private appSession: Session | undefined;
    private fileAccessSession: Session | undefined;

    load(): void {
        this.store.profiles = this.permissionStore.loadSync().value.profiles;
    }

    setProtectedSessions(appSession: Session, fileAccessSession: Session): void {
        this.appSession = appSession;
        this.fileAccessSession = fileAccessSession;
    }

    get(ses: Session, origin: string, key: BrowserPermissionKey): PermissionDecision | undefined {
        const profileName = this.profileKeyFor(ses);
        if (profileName === undefined) return undefined;
        if (profileName !== null) return this.store.profiles[profileName]?.[origin]?.[key];
        return this.decisionMap(ses, profileName)?.get(storageKey(origin, key));
    }

    set(ses: Session, profileName: string | null, origin: string, key: BrowserPermissionKey, decision: PermissionDecision): void {
        if (profileName === null) {
            this.decisionMap(ses, profileName)?.set(storageKey(origin, key), decision);
            return;
        }
        this.store.profiles[profileName] ??= Object.create(null) as PermissionStoreData["profiles"][string];
        this.store.profiles[profileName][origin] ??= Object.create(null) as Record<string, PermissionDecision>;
        this.store.profiles[profileName][origin][key] = decision;
        this.writeStore();
    }

    reset(ses: Session, origin: string): boolean {
        const profileName = this.profileKeyFor(ses);
        if (profileName === undefined) return false;
        if (profileName === null) {
            const decisions = this.decisionMap(ses, profileName);
            for (const key of decisions?.keys() ?? []) {
                if (key.startsWith(`${origin}\u0000`)) decisions?.delete(key);
            }
            return true;
        }
        if (!this.store.profiles[profileName]?.[origin]) return true;
        delete this.store.profiles[profileName][origin];
        if (!Object.keys(this.store.profiles[profileName]).length) delete this.store.profiles[profileName];
        this.writeStore();
        return true;
    }

    list(ses: Session, origin: string): SitePermissionEntry[];
    list(profileName: string): Array<{ origin: string; permission: string; decision: PermissionDecision }>;
    list(sesOrProfile: Session | string, origin?: string): SitePermissionEntry[] | Array<{ origin: string; permission: string; decision: PermissionDecision }> {
        if (typeof sesOrProfile === "string") {
            const origins = this.store.profiles[sesOrProfile] ?? {};
            return Object.entries(origins).flatMap(([profileOrigin, permissions]) =>
                Object.entries(permissions).map(([permission, decision]) => ({ origin: profileOrigin, permission, decision })));
        }
        if (origin === undefined) return [];
        const ses = sesOrProfile;
        const profileName = this.profileKeyFor(ses);
        if (profileName === undefined) return [];
        const decisions = profileName === null
            ? Array.from(this.decisionMap(ses, profileName)?.entries() ?? [])
            : Object.entries(this.store.profiles[profileName]?.[origin] ?? {});
        const offered = offeredPermissionKeys(webSessionKind(ses));
        const remembered: SitePermissionEntry[] = decisions.flatMap(([storedKey, decision]) => {
            const key = profileName === null
                ? storedKey.startsWith(`${origin}\u0000`) ? storedKey.slice(origin.length + 1) : ""
                : storedKey;
            return key && isSitePermissionKey(key) && (offered.has(key) || EXTERNAL_SCHEMES.has(key.slice("openExternal:".length)))
                ? [{ key: key as BrowserPermissionKey, decision }]
                : [];
        });
        const byKey = new Map(remembered.map(({ key, decision }) => [key, decision]));
        return [
            ...Array.from(offered).map((key) => ({ key, decision: byKey.get(key) })),
            ...remembered.filter(({ key }) => key.startsWith("openExternal:")) as SitePermissionEntry[],
        ];
    }

    hasSavedProfile(profileName: string): boolean {
        return Object.hasOwn(this.store.profiles, profileName);
    }

    remove(profileName: string): void;
    remove(profileName: string, origin: string, permission: string): void;
    remove(profileName: string, origin?: string, permission?: string): void {
        if (origin === undefined) {
            if (!this.store.profiles[profileName]) return;
            delete this.store.profiles[profileName];
            this.writeStore();
            return;
        }
        if (permission === undefined) return;
        const permissions = this.store.profiles[profileName]?.[origin];
        if (!permissions) return;
        delete permissions[permission];
        if (!Object.keys(permissions).length) delete this.store.profiles[profileName][origin];
        if (!Object.keys(this.store.profiles[profileName]).length) delete this.store.profiles[profileName];
        this.writeStore();
    }

    private isProtected(ses: Session): boolean {
        return ses === this.appSession || ses === this.fileAccessSession;
    }

    isProtectedSession(ses: Session): boolean {
        return this.isProtected(ses);
    }

    /** A saved profile's key, null for decisions kept in memory, undefined for an unknown session. */
    profileKeyFor(ses: Session): string | null | undefined {
        const partition = partitionOf(ses);
        if (!partition) return undefined;
        return partition.kind === "profile" ? savedKey(partition.profileName) ?? null : null;
    }

    /** A private session ended: its answers go with it. */
    forgetSession(ses: Session): void {
        this.privateDecisions.delete(ses);
    }

    private decisionMap(ses: Session, profileName: string | null): Map<string, PermissionDecision> | undefined {
        if (profileName !== null) return undefined;
        let decisions = this.privateDecisions.get(ses);
        if (!decisions) { decisions = new Map(); this.privateDecisions.set(ses, decisions); }
        return decisions;
    }

    private writeStore(): void {
        this.permissionStore.saveSync(this.store);
    }
}

export const sitePermissionStore = new SitePermissionStore();
onPrivateSessionEnded((ses) => sitePermissionStore.forgetSession(ses));

/** May a document of this session use protected media? `topUrl` is the page's top-level address. */
export function mayUseProtectedMedia(ses: Session, topUrl: string | undefined): boolean {
    if (!isPrivatePageSession(ses)) return true; // the app window and profiles
    const origin = normalizeOrigin(topUrl);
    return webSessionKind(ses) === "incognito" && !!origin && sitePermissionStore.get(ses, origin, "mediaKeySystem") === "allow";
}

export function getSitePermissionEntries(ses: Session, originValue: string): SitePermissionEntry[] {
    const origin = normalizeOrigin(originValue);
    if (!origin || sitePermissionStore.isProtectedSession(ses)) return [];
    return sitePermissionStore.list(ses, origin);
}

export function setSitePermissionDecision(
    ses: Session,
    originValue: string,
    key: string,
    decision: PermissionDecision,
): boolean {
    const origin = normalizeOrigin(originValue);
    if (!origin || sitePermissionStore.isProtectedSession(ses)
        || (decision !== "allow" && decision !== "block") || !isSitePermissionKey(key)) return false;
    const profileName = sitePermissionStore.profileKeyFor(ses);
    if (profileName === undefined) return false;
    if (key.startsWith("openExternal:") && !sitePermissionStore.get(ses, origin, key)) return false;
    if (!key.startsWith("openExternal:") && !offeredPermissionKeys(webSessionKind(ses)).has(key)) return false;
    sitePermissionStore.set(ses, profileName, origin, key, decision);
    return true;
}

export function resetSitePermissionDecisions(ses: Session, originValue: string): boolean {
    const origin = normalizeOrigin(originValue);
    if (!origin || sitePermissionStore.isProtectedSession(ses)) return false;
    return sitePermissionStore.reset(ses, origin);
}

export function listProfilePermissionDecisions(profileName: string): Array<{ origin: string; permission: string; decision: PermissionDecision }> {
    const key = savedKey(profileName);
    if (key === undefined) return [];
    return sitePermissionStore.list(key) as Array<{ origin: string; permission: string; decision: PermissionDecision }>;
}

export function hasSavedProfilePermissionDecisions(profileName: string): boolean {
    const key = savedKey(profileName);
    return key !== undefined && sitePermissionStore.hasSavedProfile(key);
}

export function removeProfilePermissionDecision(profileName: string, origin: string, permission: string): void {
    const key = savedKey(profileName);
    if (key !== undefined) sitePermissionStore.remove(key, origin, permission);
}

export function clearProfilePermissionDecisions(profileName: string): void {
    const key = savedKey(profileName);
    if (key !== undefined) sitePermissionStore.remove(key);
}
