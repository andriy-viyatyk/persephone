import type { IAiMember, IAiVisionDescriptor } from "ai-vision";
import { getPlatformFeature } from "../../../../shared/platform-features";

const SHELL_MEMBERS: readonly IAiMember[] = [
    { name: "openExternal", kind: "method", signature: "openExternal(url)", summary: "Open a URL in the OS default browser (outside Persephone).", caution: "launches an external application" },
    { name: "startScreenSnip", kind: "method", signature: "startScreenSnip(hideWindows)", summary: "Run the native screen-snip tool; returns a PNG data URL, or null if cancelled or a snip is already open; throws when the capture program fails.", caution: "blocks on the user; can hide every Persephone window" },
    { name: "version", kind: "property", node: true, summary: "Runtime versions and update check." },
    { name: "encryption", kind: "property", node: true, summary: "Password-based AES-GCM text encryption." },
];

const VERSION_SERVICE_MEMBERS: readonly IAiMember[] = [
    { name: "runtimeVersions", kind: "method", signature: "runtimeVersions()", summary: "Electron, Node and Chrome versions." },
    { name: "checkForUpdates", kind: "method", signature: "checkForUpdates(force?)", summary: "Check for application updates." },
];

const ENCRYPTION_SERVICE_MEMBERS: readonly IAiMember[] = [
    { name: "encrypt", kind: "method", signature: "encrypt(text, password)", summary: "Encrypt text with a password; returns ENC-v002 text." },
    { name: "decrypt", kind: "method", signature: "decrypt(encryptedText, password)", summary: "Decrypt ENC-v001 or ENC-v002 text; fails for a wrong password or changed text, damaged text, or a newer format." },
    { name: "isEncrypted", kind: "method", signature: "isEncrypted(text)", summary: "Whether text carries the encrypted prefix." },
];

export function describeShell(_instance: unknown): IAiVisionDescriptor {
    const snipAvailability = getPlatformFeature("screen.snip");
    const snipReason = snipAvailability.available === false ? ` ${snipAvailability.reason}` : "";
    const members = SHELL_MEMBERS.map((member) => member.name === "startScreenSnip"
        ? { ...member, summary: `${member.summary}${snipReason}` }
        : member);
    return {
        kind: "Shell",
        summary: "OS browser, screen snip, text encryption, versions.",
        members,
        summarize: () => ({ kind: "Shell" }),
    };
}

export function describeVersionService(_instance: unknown): IAiVisionDescriptor {
    return {
        kind: "VersionService",
        summary: "Runtime versions and application updates.",
        members: VERSION_SERVICE_MEMBERS,
        summarize: () => ({ kind: "VersionService" }),
    };
}

export function describeEncryptionService(_instance: unknown): IAiVisionDescriptor {
    return {
        kind: "EncryptionService",
        summary: "Password-based AES-GCM text encryption.",
        members: ENCRYPTION_SERVICE_MEMBERS,
        summarize: () => ({ kind: "EncryptionService" }),
    };
}
