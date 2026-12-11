import { execFileSync } from "child_process";
import fs from "node:fs";
import path from "node:path";
import type { ExternalExecutableLookup, ExternalExecutableSpec } from "./external-executable";

export function findWindowsExecutable(command: string): string | undefined {
    if (!command) return undefined;
    const hasPath = command.includes("\\") || command.includes("/");
    if (hasPath) {
        try {
            const resolved = path.resolve(command);
            return fs.statSync(resolved).isFile() ? resolved : undefined;
        } catch {
            return undefined;
        }
    }
    try {
        const result = execFileSync("where", [command], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
        return result.split(/\r?\n/).find((line) => line.trim())?.trim();
    } catch {
        return undefined;
    }
}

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
