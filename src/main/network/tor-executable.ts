import { resolveExternalExecutable, type ExternalExecutableSpec } from "../os/external-executable";

const TOR_NOT_FOUND_MESSAGE = "Tor not found on PATH. Install Tor or set the Tor executable path in Settings.";
// Windows has no default location: the user supplies tor.exe.
const TOR_SPEC: ExternalExecutableSpec = { linuxNames: ["tor"] };

export function resolveTorExecutable(configuredPath: string): { executable?: string; error?: string } {
    const resolved = resolveExternalExecutable(TOR_SPEC, configuredPath);
    if ("executable" in resolved) return { executable: resolved.executable };
    switch (resolved.problem) {
        case "not-configured": return { error: "Tor is not configured: set tor.exe-path in Settings." };
        case "not-found": return { error: TOR_NOT_FOUND_MESSAGE };
        case "configured-not-found": return { error: `Tor executable not found or not executable: ${configuredPath}` };
    }
}
