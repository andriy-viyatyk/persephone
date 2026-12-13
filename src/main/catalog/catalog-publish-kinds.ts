import { parseStrictSemVer } from "../../shared/version-utils";
import { validateCatalogEntryPath } from "../../shared/catalog/catalog-format";
import { siteExtensionCatalogKind, toolsetCatalogKind } from "../../shared/catalog/catalog-kinds";
import { validateSiteExtensionFetchHosts } from "../../shared/site-extension-hosts";
import { validateSiteExtensionHosts } from "../../shared/site-extension-validation";
import { validateSiteExtensionRequestRules } from "../../shared/site-extension-request-rules";
import { validateToolsManifest } from "../../shared/tools/tools-manifest";
import { replaceCatalogManifestVersion } from "../../shared/catalog/catalog-publish";
import type { CatalogPublishSelectionPolicy } from "./catalog-publish-review";

export type CatalogPublishableKind = "toolset" | "siteExtension";

/** Toolset secrets are forbidden even when tracked or reached through a selected parent directory. */
export function isToolsetPublishSecretPath(relativePath: string): boolean {
    return relativePath.split(/[\\/]/).some((segment) => segment.startsWith(".env"));
}

export function toolsetPublishSelectionPolicy(): CatalogPublishSelectionPolicy {
    return {
        exclusions: ["node_modules/", ".env*", "*.log", "data/", "*.db", "*.sqlite", "*.sqlite3", "*.db-journal", "*.db-wal", "*.db-shm", ".git"],
        isExcluded: (relativePath) => isToolsetPublishSecretPath(relativePath)
            || relativePath.split(/[\\/]/).some((segment) => segment === "node_modules" || segment === "data")
            || /\.(?:log|db|sqlite|sqlite3|db-journal|db-wal|db-shm)$/.test(relativePath),
        rejectPath: (relativePath) => isToolsetPublishSecretPath(relativePath)
            ? new TypeError(".env files are never published.") : undefined,
        folderLabel: "toolset",
    };
}

export function siteExtensionPublishSelectionPolicy(): CatalogPublishSelectionPolicy {
    return {
        exclusions: ["node_modules/", ".env*", "*.log", "data/", "*.db", "*.sqlite", "*.sqlite3", "*.db-journal", "*.db-wal", "*.db-shm", ".git"],
        isExcluded: (relativePath) => relativePath.split(/[\\/]/).some((segment) => segment === ".git" || segment === "node_modules"
            || segment === "data" || segment.startsWith(".env"))
            || /\.(?:log|db|sqlite|sqlite3|db-journal|db-wal|db-shm)$/.test(relativePath),
        folderLabel: "site extension",
    };
}

/** Validate a local publish manifest before showing it in review or accepting a main-process request. */
export function validateCatalogPublishManifest(kind: CatalogPublishableKind, id: string, text: string): { version?: string } {
    const descriptor = kind === "toolset" ? toolsetCatalogKind : siteExtensionCatalogKind;
    if (!descriptor.isValidId(id)) throw new TypeError(`Invalid ${kind} catalog id.`);
    let value: unknown;
    try { value = JSON.parse(text) as unknown; }
    catch { throw new TypeError(`${descriptor.manifestFile} must contain valid JSON.`); }
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError(`${descriptor.manifestFile} must be a JSON object.`);
    const manifest = value as Record<string, unknown>;
    if (kind === "toolset") {
        const validation = validateToolsManifest(value);
        if (!validation.ok) throw new TypeError(validation.errors.join(" "));
        if (manifest.name !== id) throw new TypeError(`The toolset name must match its folder name (${id}).`);
        if (manifest.version !== undefined && (typeof manifest.version !== "string" || !parseStrictSemVer(manifest.version))) {
            throw new TypeError("Toolset version must be strict SemVer.");
        }
        return typeof manifest.version === "string" ? { version: manifest.version } : {};
    }
    if (typeof manifest.name !== "string" || !manifest.name.trim() || typeof manifest.version !== "string" || !parseStrictSemVer(manifest.version)
        || typeof manifest.description !== "string" || !manifest.description.trim()
        || !validateSiteExtensionHosts(manifest.hosts)
        || !validateSiteExtensionFetchHosts(manifest.fetchHosts === undefined ? [] : manifest.fetchHosts)
        || !validateSiteExtensionRequestRules(manifest.requestRules === undefined ? [] : manifest.requestRules)) {
        throw new TypeError("Site extension manifest is invalid.");
    }
    if (manifest.script !== undefined && (typeof manifest.script !== "string" || !manifest.script.trim()
        || /^[a-z]:[\\/]|^[\\/]{1,2}/i.test(manifest.script) || manifest.script.split(/[\\/]/).includes(".."))) {
        throw new TypeError("Site extension script path must stay inside the extension folder.");
    }
    return { version: manifest.version };
}

export function validateCatalogPublishPath(kind: CatalogPublishableKind, id: string, value: string): string {
    (kind === "toolset" ? toolsetCatalogKind : siteExtensionCatalogKind).isValidId(id) || (() => { throw new TypeError(`Invalid ${kind} catalog id.`); })();
    return validateCatalogEntryPath(id, value, kind === "toolset" ? "toolset" : "site extension");
}

export function readCatalogPublishReleaseVersion(kind: CatalogPublishableKind, id: string, text: string, tagVersion: string): string {
    const descriptor = kind === "toolset" ? toolsetCatalogKind : siteExtensionCatalogKind;
    const validation = validateCatalogPublishManifest(kind, id, text);
    const result = descriptor.readReleaseVersion(text, id, tagVersion);
    if ("error" in result) throw new TypeError(result.error);
    return validation.version ?? result.version;
}

/** Change or add only the top-level version token, retaining all other manifest bytes. */
export function setCatalogPublishManifestVersion(kind: CatalogPublishableKind, id: string, text: string, version: string): string {
    if (!parseStrictSemVer(version)) throw new TypeError("Version must be strict SemVer.");
    let parsed: unknown;
    try { parsed = JSON.parse(text) as unknown; }
    catch { throw new TypeError("Manifest must contain valid JSON."); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new TypeError("Manifest must be a JSON object.");
    const hasVersion = Object.prototype.hasOwnProperty.call(parsed, "version");
    const validate = (candidate: string): void => { validateCatalogPublishManifest(kind, id, candidate); };
    const messages = {
        invalidObject: () => new TypeError("Manifest must be a JSON object."),
        invalidKey: () => new TypeError("Manifest has an invalid property."),
        invalidProperty: () => new TypeError("Manifest has an invalid property."),
        invalidStructure: () => new TypeError("Manifest has invalid JSON structure."),
        duplicateKey: (key: string) => new TypeError(`Manifest contains duplicate key "${key}".`),
        invalidVersion: () => new TypeError("Manifest must contain one top-level version string."),
    };
    if (hasVersion) return replaceCatalogManifestVersion(text, version, validate, messages);
    const close = text.lastIndexOf("}");
    if (close < 0) throw new TypeError("Manifest must be a JSON object.");
    const before = text.slice(0, close);
    const after = text.slice(close);
    const hasProperties = Object.keys(parsed).length > 0;
    const newline = text.includes("\r\n") ? "\r\n" : "\n";
    const childIndent = /^([ \t]*)"/m.exec(text)?.[1] ?? "  ";
    const closeIndent = /^[ \t]*/.exec(text.slice(text.lastIndexOf(newline, close - 1) + 1, close))?.[0] ?? "";
    const insertion = hasProperties ? `,${newline}${childIndent}"version": ${JSON.stringify(version)}${newline}${closeIndent}`
        : `${newline}${childIndent}"version": ${JSON.stringify(version)}${newline}${closeIndent}`;
    const updated = `${before}${insertion}${after}`;
    validate(updated);
    return updated;
}
