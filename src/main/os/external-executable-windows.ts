import fs from "node:fs";
import type { ExternalExecutableLookup, ExternalExecutableSpec } from "./external-executable";
import { findWindowsExecutable } from "../../shared/windows-executable-lookup";

export function createWindowsExecutableLookup(): ExternalExecutableLookup {
    const findName = (spec: ExternalExecutableSpec) => spec.windowsNames?.find((name) => findWindowsExecutable(name));
    return {
        findConfigured: findWindowsExecutable,
        findDefault(spec) {
            const fixed = spec.windowsPaths?.find((candidate) => fs.existsSync(candidate));
            if (fixed) return fixed;
            const name = findName(spec);
            return name ? findWindowsExecutable(name) : undefined;
        },
        findName,
        hasDefault: (spec) => Boolean(spec.windowsPaths?.length || spec.windowsNames?.length),
    };
}
