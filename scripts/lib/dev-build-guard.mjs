import { readFile } from "node:fs/promises";
import path from "node:path";

/** A server that holds its port but gives no answer in this time counts as running: refusing is the safe mistake. */
const ANSWER_TIMEOUT_MS = 5000;

async function readMarker(root) {
    try {
        const marker = JSON.parse(await readFile(path.join(root, ".vite", "dev-server.json"), "utf8"));
        const valid = Number.isSafeInteger(marker?.pid) && marker.pid > 0 && typeof marker.url === "string";
        return valid ? marker : undefined;
    } catch {
        return undefined;
    }
}

function processLives(pid) {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return error.code === "EPERM";
    }
}

/** The marker of the dev server that uses the build folder of `root` now, or `undefined`. */
export async function findRunningDevServer(root = process.cwd()) {
    const marker = await readMarker(root);
    if (!marker || !processLives(marker.pid)) return undefined;
    // A process id is reused, so the server of the marker must answer too. Any HTTP answer counts.
    try {
        const response = await fetch(marker.url, {
            signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS),
            redirect: "manual",
        });
        await response.body?.cancel();
        return marker;
    } catch (error) {
        return error.name === "TimeoutError" ? marker : undefined;
    }
}

export function describeDevServer(marker) {
    return `process ${marker.pid}, ${marker.url}, started ${marker.startedAt}`;
}

/** For a script that is about to replace the build folder of the working directory. */
export async function exitIfDevServerRuns(command) {
    const marker = await findRunningDevServer();
    if (!marker) return;
    console.error(`A development server is using this build folder: ${describeDevServer(marker)}.\n`
        + `Stop it first (Ctrl+C in its terminal), then run ${command} again.\n`
        + "If that process is not a Persephone development server, delete .vite/dev-server.json.");
    process.exit(1);
}
