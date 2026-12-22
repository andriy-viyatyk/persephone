import fs from "node:fs/promises";
import path from "node:path";
import { errMessage } from "../shared/utils.js";
import { normalizeTestFile, testIdentityKey, type TestIdentity } from "./test-identity.js";

export async function readTestSelection(file: string): Promise<Set<string>> {
    let value: unknown;
    try { value = JSON.parse(await fs.readFile(file, "utf8")); }
    catch (error) { throw new Error(`Cannot read test selection ${file}: ${errMessage(error)}`, { cause: error }); }
    if (!value || typeof value !== "object" || !("version" in value) || value.version !== 1 || !("tests" in value) || !Array.isArray(value.tests)) {
        throw new Error(`Invalid test selection ${file}: expected version 1 and a tests array.`);
    }
    if (Object.keys(value).some((key) => key !== "version" && key !== "tests")) throw new Error(`Invalid test selection ${file}: only version and tests fields are supported.`);
    const identities: TestIdentity[] = [];
    for (const item of value.tests) {
        if (!item || typeof item !== "object" || !("file" in item) || typeof item.file !== "string" || !item.file.trim()
            || !("name" in item) || typeof item.name !== "string" || !item.name.trim()
            || Object.keys(item).some((key) => key !== "file" && key !== "name")) {
            throw new Error(`Invalid test selection ${file}: each tests entry must contain only non-empty file and name strings.`);
        }
        identities.push({ file: path.resolve(item.file), name: item.name });
    }
    const keys = identities.map(testIdentityKey);
    if (new Set(keys).size !== keys.length) throw new Error(`Invalid test selection ${file}: duplicate test identities.`);
    return new Set(keys);
}

/** A manifest naming a test that discovery did not find is a configuration error. */
export function assertManifestIdentitiesExist(files: Array<{ file: string; tests: Array<{ name: string }>; loadFailure?: unknown }>, selected: Set<string>, testPath: string): void {
    const found = new Set(files.flatMap((group) => group.tests.map((descriptor) => testIdentityKey({ file: group.file, name: descriptor.name }))));
    // The tests of a file that cannot load are unknown; the load failure itself is what the run reports.
    const unloaded = new Set(files.filter((group) => group.loadFailure).map((group) => normalizeTestFile(group.file)));
    const missing = [...selected].filter((key) => !found.has(key) && !unloaded.has(key.split("\0")[0]));
    if (missing.length) throw new Error(`Test selection contains ${missing.length} identities outside ${testPath}.`);
}

export function selectedByManifest(file: string, name: string, selected: Set<string> | undefined): boolean {
    return selected === undefined || selected.has(testIdentityKey({ file, name }));
}

export function selectedByGrep(name: string, pattern: RegExp | undefined): boolean {
    return pattern === undefined || pattern.test(name);
}
