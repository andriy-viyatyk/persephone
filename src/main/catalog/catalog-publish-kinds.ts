import { parseStrictSemVer } from "../../shared/version-utils";
import { validateCatalogEntryPath } from "../../shared/catalog/catalog-format";
import { onDemandCatalogKinds } from "../../shared/catalog/catalog-kinds";
import type { OnDemandCatalogKind } from "../../shared/catalog/catalog-result";
import { replaceCatalogManifestVersion } from "../../shared/catalog/catalog-publish";

export function validateCatalogPublishPath(kind: OnDemandCatalogKind, id: string, value: string): string {
    const descriptor = onDemandCatalogKinds[kind];
    if (!descriptor.isValidId(id)) throw new TypeError(`Invalid ${kind} catalog id.`);
    return validateCatalogEntryPath(id, value, descriptor.label);
}

/** Change or add only the top-level version token, retaining all other manifest bytes. */
export function setCatalogPublishManifestVersion(kind: OnDemandCatalogKind, id: string, text: string, version: string): string {
    if (!parseStrictSemVer(version)) throw new TypeError("Version must be strict SemVer.");
    let parsed: unknown;
    try { parsed = JSON.parse(text) as unknown; }
    catch { throw new TypeError("Manifest must contain valid JSON."); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new TypeError("Manifest must be a JSON object.");
    const hasVersion = Object.prototype.hasOwnProperty.call(parsed, "version");
    const validate = (candidate: string): void => { onDemandCatalogKinds[kind].validateManifest(candidate, id); };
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
