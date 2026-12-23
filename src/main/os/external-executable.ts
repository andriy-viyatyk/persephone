import { spawn } from "child_process";
import { selectPlatformBackend } from "../../shared/platform-backend";
import { getPlatformFeature, type PlatformFeatureId } from "../../shared/platform-features";
import { createLinuxExecutableLookup } from "./external-executable-linux";
import { createWindowsExecutableLookup } from "./external-executable-windows";

/** How one tool is found on each platform. A missing field means "no such lookup on that platform". */
export interface ExternalExecutableSpec {
    /** Names searched on PATH on Linux, in priority order. */
    linuxNames?: readonly string[];
    /** Windows: fixed install locations probed when nothing is configured. */
    windowsPaths?: readonly string[];
    /** Windows: command names searched on PATH when nothing is configured, in priority order. */
    windowsNames?: readonly string[];
    /** The feature that says this tool can be auto-detected here; default lookup is skipped when it is unavailable. */
    autoDetectFeature?: PlatformFeatureId;
}

export type ExternalExecutableResolution =
    | { found: true; executable: string }
    | { found: false; problem: "not-configured" | "not-found" | "configured-not-found" };

/** The per-platform executable lookup, selected by `desktop.executableLookup`. */
export interface ExternalExecutableLookup {
    findConfigured(value: string): string | undefined;
    findDefault(spec: ExternalExecutableSpec): string | undefined;
    /** The matching candidate NAME, for detection. */
    findName(spec: ExternalExecutableSpec): string | undefined;
    /** Does this platform have any default source for the spec. */
    hasDefault(spec: ExternalExecutableSpec): boolean;
}

const lookup = selectPlatformBackend<ExternalExecutableLookup>("desktop.executableLookup", {
    win32: createWindowsExecutableLookup,
    linux: createLinuxExecutableLookup,
});

// Asked first, so the unsupported backend is never called.
const lookupAvailable = getPlatformFeature("desktop.executableLookup").available;

/** Finds the executable for a tool: validates `configured` when set, otherwise searches the spec's default sources. */
export function resolveExternalExecutable(spec: ExternalExecutableSpec, configured: string): ExternalExecutableResolution {
    if (!lookupAvailable) return { found: false, problem: configured ? "configured-not-found" : "not-configured" };
    if (configured) {
        const executable = lookup.findConfigured(configured);
        return executable ? { found: true, executable } : { found: false, problem: "configured-not-found" };
    }
    const canDetect = lookup.hasDefault(spec)
        && (!spec.autoDetectFeature || getPlatformFeature(spec.autoDetectFeature).available);
    if (!canDetect) return { found: false, problem: "not-configured" };
    const executable = lookup.findDefault(spec);
    return executable ? { found: true, executable } : { found: false, problem: "not-found" };
}

/** The first candidate name of the spec that resolves on this platform. */
export function detectExternalExecutableName(spec: ExternalExecutableSpec): string | undefined {
    return lookupAvailable ? lookup.findName(spec) : undefined;
}

/** Spawns a program detached and resolves once it started. */
export function launchDetached(executable: string, args: readonly string[], cwd?: string): Promise<void> {
    const proc = spawn(executable, [...args], { cwd, detached: true, stdio: "ignore" });
    return new Promise((resolve, reject) => {
        proc.once("spawn", () => { proc.unref(); resolve(); });
        proc.once("error", reject);
    });
}
