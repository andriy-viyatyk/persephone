import path from "node:path";
import { pathsAreCaseInsensitive } from "../shared/platform";

export interface TestIdentity { file: string; name: string; }

export const MODULE_IMPORT_NAME = "<module import>";

/** A saved name that stands for every test of its file. */
export function isWholeFileName(name: string): boolean {
    return name === MODULE_IMPORT_NAME || name === "<beforeAll>" || name === "<afterAll>";
}

export function normalizeTestFile(file: string): string {
    const normalized = path.normalize(path.resolve(file));
    return pathsAreCaseInsensitive ? normalized.toLowerCase() : normalized;
}

export function testIdentityKey(identity: TestIdentity): string {
    return `${normalizeTestFile(identity.file)}\0${identity.name}`;
}
