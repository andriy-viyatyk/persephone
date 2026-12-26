import path from "node:path";
import { fileURLToPath } from "node:url";

// Deadline values are milliseconds before the caller's scale is applied once.
export const BASE_TIMEOUTS = Object.freeze({
    startup: 30000,
    request: 30000,
    wait: 10000,
    poll: 200,
    shutdown: 5000,
    screenshot: 5000,
    devProbe: 3000,
});

export const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const RUNNER_ROOT = path.resolve(REPOSITORY_ROOT, "integration-test");
export const TEST_ROOT = path.join(RUNNER_ROOT, "tests");
export const FIXTURE_ROOT = path.join(RUNNER_ROOT, "fixtures");
export const HTTP_FIXTURE_ROOT = path.join(FIXTURE_ROOT, "http");
// Test-only self-signed certificate for 127.0.0.1 and localhost; trusted only by test instances.
export const TLS_FIXTURE_CERT_PATH = path.join(RUNNER_ROOT, "lib", "tls", "fixture-cert.pem");
export const TLS_FIXTURE_KEY_PATH = path.join(RUNNER_ROOT, "lib", "tls", "fixture-key.pem");
export const SEED_ROOT = path.join(RUNNER_ROOT, "seed");
export const REPORT_ROOT = path.join(RUNNER_ROOT, "reports");
export const RUNS_ROOT = path.join(REPORT_ROOT, "runs");
export const TEST_SETUP_PATH = path.join(RUNNER_ROOT, "test-setup.mjs");
export const KEEP_OPEN_PATH = path.join(REPORT_ROOT, "keep-open.json");
export const LOCK_PATH = path.join(RUNNER_ROOT, ".runner.lock");
export const DEV_MARKER_PATH = path.join(REPOSITORY_ROOT, ".vite", "dev-server.json");
export const DEV_MAIN_PATH = path.join(REPOSITORY_ROOT, ".vite", "build", "main.js");
export const RESTART_DEV_NOTICE = "The dev bundle was replaced; run npm start again before dev tests.";
export const PROD_BUILD_BLOCKED_MESSAGE = "stop npm start first; --prod rebuilds .vite/build, then run npm start again";

export const MAX_WORKERS = 4;
/** The variable that tells a product runner, and so its tests, which worker it belongs to. */
export const WORKER_ENV = "PERSEPHONE_UITEST_WORKER";

/**
 * Everything one worker owns: the profile name (and so the pipe), the profile folder and the ports. Worker 1 is the
 * only worker of a run without `--workers`; worker n adds 100 * (n - 1) to each port.
 */
export function createWorker(index) {
    if (!Number.isInteger(index) || index < 1 || index > MAX_WORKERS) throw new Error(`Invalid worker number: ${index}.`);
    const offset = 100 * (index - 1);
    const suffix = index === 1 ? "" : `-${index}`;
    return Object.freeze({
        index,
        profileName: `uitest${suffix}`,
        profileRoot: path.join(RUNNER_ROOT, `.profile${suffix}`),
        ports: Object.freeze({
            mcp: 17865 + offset, video: 17866 + offset, http: 17867 + offset,
            https: 17868 + offset, mneme: 17700 + offset, tor: 19052 + offset,
        }),
    });
}

export const mcpUrl = (worker) => `http://127.0.0.1:${worker.ports.mcp}/mcp`;
export const httpFixtureUrl = (worker) => `http://127.0.0.1:${worker.ports.http}`;

// The constants below are for tests and test helpers: they belong to the worker of the product runner that loaded
// this module. The runner and lib/ use worker records, so a variable left in a shell cannot move them.
const requestedWorker = Number(process.env[WORKER_ENV]);
const current = createWorker(requestedWorker >= 1 && requestedWorker <= MAX_WORKERS && Number.isInteger(requestedWorker) ? requestedWorker : 1);
export const PROFILE_NAME = current.profileName;
export const PROFILE_ROOT = current.profileRoot;
export const MCP_URL = mcpUrl(current);
export const HTTP_FIXTURE_PORT = current.ports.http;
export const HTTP_FIXTURE_URL = httpFixtureUrl(current);
export const HTTPS_FIXTURE_PORT = current.ports.https;
export const HTTPS_FIXTURE_URL = `https://127.0.0.1:${HTTPS_FIXTURE_PORT}`;
export const MNEME_PORT = current.ports.mneme;

export function createTimeouts(scale = 1) {
    return { ...Object.fromEntries(Object.entries(BASE_TIMEOUTS).map(([name, value]) => [name, Math.min(2_147_483_647, Math.max(1, Math.round(value * scale)))])), scale };
}
