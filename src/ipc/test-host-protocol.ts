import path from "node:path";

// `integration-test/run.mjs` loads this file with Node type stripping: only erasable TypeScript, no relative import.

/** Precedes the JSON configuration in the test host's argv. Electron can append its own switches
 *  after a utility process's arguments, so the host finds its configuration by this marker. */
export const TEST_HOST_CONFIG_MARKER = "--persephone-test-host-config";

// ── Test-instance options: what the host passes to the app it launches ──

const TEST_INSTANCE_FLAG = "--test-instance";
const MCP_PORT_PREFIX = "--test-mcp-port";
const LOG_DIR_PREFIX = "--test-log-dir";
const DESKTOP_PREFIX = "--test-desktop";

export interface TestInstanceOptions { port: number; logDirectory?: string; desktop?: string; }

export function buildTestInstanceOptions(options: TestInstanceOptions): string[] {
    return [
        TEST_INSTANCE_FLAG, `${MCP_PORT_PREFIX}=${options.port}`,
        ...(options.logDirectory ? [`${LOG_DIR_PREFIX}=${options.logDirectory}`] : []),
        ...(options.desktop ? [`${DESKTOP_PREFIX}=${options.desktop}`] : []),
    ];
}

/**
 * Chromium switches of an owned test instance. Both must be on the command line (`app.commandLine.appendSwitch` from
 * the main script is too late), and the app sets no other `--disable-features` (Chromium keeps only one).
 *
 * Keep the app's cookie encryption out of the desktop keyring (US-2429). On Linux Chromium gets its key from GNOME
 * Keyring, both directly (libsecret) and through the xdg Secret portal; a keyring locked by automatic login makes every
 * persistent session wait behind its unlock prompt, so navigations and fetches time out. The test profile is thrown
 * away, so a fixed key is enough: `--password-store=basic` turns off the libsecret route, and disabling the
 * `DbusSecretPortal` feature turns off the portal route, which ignores the password store. Windows and macOS ignore both.
 *
 * `CalculateNativeWinOcclusion` (Windows): with it, a window on another virtual desktop or behind the lock screen counts
 * as covered, and board frames, which run in their own process, get no animation frames, also in unseen mode.
 */
export const CHROMIUM_SWITCHES: readonly string[] = [
    "--password-store=basic",
    "--disable-features=DbusSecretPortal,CalculateNativeWinOcclusion",
];

/** The internal options the test host passes to the app it launches. One list, so the controller's
 *  own `--test-*` parser, the launch operands, second-instance handling and the host agree. */
export function isTestInstanceOption(argument: string): boolean {
    return argument === TEST_INSTANCE_FLAG || argument.startsWith(`${MCP_PORT_PREFIX}=`)
        || argument.startsWith(`${LOG_DIR_PREFIX}=`) || argument.startsWith(`${DESKTOP_PREFIX}=`);
}

export function hasTestInstanceOptions(args: string[]): boolean {
    return args.some(isTestInstanceOption);
}

/** Remove test-instance options without validating them. Launch operands are read at module load
 *  (`launch-inputs.ts`), where a throw would abort the app with a load-error dialog; validation
 *  happens in `setupMainProcess`, which reports and exits cleanly. */
export function stripTestInstanceOptions(args: string[]): string[] {
    return args.filter((argument) => !isTestInstanceOption(argument));
}

export function parseTestInstanceOptions(args: string[]): { options?: TestInstanceOptions; remaining: string[] } {
    let found = false;
    let port: number | undefined;
    let logDirectory: string | undefined;
    let desktop: string | undefined;
    const remaining: string[] = [];
    for (const argument of args) {
        if (argument === TEST_INSTANCE_FLAG) {
            if (found) throw new Error("Duplicate --test-instance option.");
            found = true;
        } else if (argument.startsWith(MCP_PORT_PREFIX)) {
            if (port !== undefined || !argument.startsWith(`${MCP_PORT_PREFIX}=`)) throw new Error("Invalid or duplicate --test-mcp-port option.");
            const value = argument.slice(`${MCP_PORT_PREFIX}=`.length);
            port = Number(value);
            if (!/^\d+$/.test(value) || !Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("--test-mcp-port must be an integer from 1024 to 65535.");
        } else if (argument.startsWith(LOG_DIR_PREFIX)) {
            if (logDirectory !== undefined || !argument.startsWith(`${LOG_DIR_PREFIX}=`)) throw new Error("Invalid or duplicate --test-log-dir option.");
            const value = argument.slice(`${LOG_DIR_PREFIX}=`.length);
            if (!value || !path.isAbsolute(value)) throw new Error("--test-log-dir must contain an absolute folder path.");
            logDirectory = value;
        } else if (argument.startsWith(DESKTOP_PREFIX)) {
            if (desktop !== undefined || !argument.startsWith(`${DESKTOP_PREFIX}=`)) throw new Error("Invalid or duplicate --test-desktop option.");
            desktop = argument.slice(`${DESKTOP_PREFIX}=`.length);
            if (!desktop) throw new Error("--test-desktop requires a virtual desktop selector.");
        } else remaining.push(argument);
    }
    if (found !== (port !== undefined)) throw new Error("--test-instance and --test-mcp-port must be provided together.");
    if (logDirectory !== undefined && !found) throw new Error("--test-log-dir requires --test-instance.");
    if (desktop !== undefined && !found) throw new Error("--test-desktop requires --test-instance.");
    if (!found) return { remaining };
    if (port === undefined) throw new Error("--test-instance requires --test-mcp-port.");
    return { options: { port, ...(logDirectory === undefined ? {} : { logDirectory }), ...(desktop === undefined ? {} : { desktop }) }, remaining };
}

// ── App log file names in the run folder ──

export const TEST_APP_LOG_FILE = "app-main.log";
export const TEST_MODE_LOG_FILES = { appConsole: "app-console.log", siteConsole: "site-console.log", network: "network.log" } as const;
/** All four files the runner pre-creates in the run folder. */
export const TEST_LOG_FILE_NAMES = [TEST_APP_LOG_FILE, ...Object.values(TEST_MODE_LOG_FILES)] as const;

/** Per-test and per-file-hook limit when neither the test nor `--test-timeout` sets one (scaled by `--timeout-scale`). */
export const DEFAULT_TEST_TIMEOUT_MS = 300_000;

// ── Host configuration ──

export type TestReporterName = "human" | "json-lines";

/** What the CLI controls: produced by the controller's argument parser, read by the host. */
export interface TestRunOptions {
    testPath: string;
    cwd: string;
    attach: boolean;
    window?: string;
    windowName?: string;
    desktop?: string;
    logFile?: string;
    logDirectory?: string;
    rerunFailed: boolean;
    testSelection?: string;
    testSetup?: string;
    with: string[];
    timeoutScale: number;
    keepOpen: boolean;
    retries: number;
    testTimeout: number;
    grep?: string;
    reporter: TestReporterName;
    summaryOnly: boolean;
}

/** The JSON after TEST_HOST_CONFIG_MARKER. Mutable: the run fills `port` (attach) and `logDirectory`. */
export interface HostConfiguration extends TestRunOptions {
    executable: string;
    devMain?: string;
    packaged: boolean;
    profile?: string;
    profileDirectory: string;
    port: number;
}

export function encodeHostConfiguration(configuration: HostConfiguration): string {
    return JSON.stringify(configuration);
}

const invalid = (key: string, expected: string): Error => new Error(`Invalid test host configuration: "${key}" must be ${expected}.`);

export function decodeHostConfiguration(raw: string): HostConfiguration {
    let value: unknown;
    try { value = JSON.parse(raw); } catch { throw new Error("Invalid test host configuration: not valid JSON."); }
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Invalid test host configuration: expected an object.");
    const record = value as Record<string, unknown>;
    const text = (key: string): string => {
        const v = record[key];
        if (typeof v !== "string") throw invalid(key, "a string");
        return v;
    };
    const optionalText = (key: string): string | undefined => {
        const v = record[key];
        if (v === undefined) return undefined;
        if (typeof v !== "string") throw invalid(key, "a string");
        return v;
    };
    const flag = (key: string): boolean => {
        const v = record[key];
        if (typeof v !== "boolean") throw invalid(key, "a boolean");
        return v;
    };
    const integer = (key: string, min: number, max: number): number => {
        const v = record[key];
        if (typeof v !== "number" || !Number.isSafeInteger(v) || v < min || v > max) {
            throw invalid(key, max === Number.MAX_SAFE_INTEGER ? "a non-negative safe integer" : `an integer from ${min} to ${max}`);
        }
        return v;
    };
    const timeoutScale = record["timeoutScale"];
    if (typeof timeoutScale !== "number" || !Number.isFinite(timeoutScale) || timeoutScale <= 0) throw invalid("timeoutScale", "a positive finite number");
    const withTags = record["with"];
    if (!Array.isArray(withTags) || withTags.some((tag) => typeof tag !== "string")) throw invalid("with", "an array of strings");
    const reporter = record["reporter"];
    if (reporter !== "human" && reporter !== "json-lines") throw invalid("reporter", "human or json-lines");
    return {
        executable: text("executable"),
        devMain: optionalText("devMain"),
        packaged: flag("packaged"),
        profile: optionalText("profile"),
        profileDirectory: text("profileDirectory"),
        port: integer("port", 1, 65535),
        testPath: text("testPath"),
        cwd: text("cwd"),
        attach: flag("attach"),
        window: optionalText("window"),
        windowName: optionalText("windowName"),
        desktop: optionalText("desktop"),
        logFile: optionalText("logFile"),
        logDirectory: optionalText("logDirectory"),
        rerunFailed: flag("rerunFailed"),
        testSelection: optionalText("testSelection"),
        testSetup: optionalText("testSetup"),
        with: withTags as string[],
        timeoutScale,
        keepOpen: flag("keepOpen"),
        retries: integer("retries", 0, Number.MAX_SAFE_INTEGER),
        testTimeout: integer("testTimeout", 0, Number.MAX_SAFE_INTEGER),
        grep: optionalText("grep"),
        reporter,
        summaryOnly: flag("summaryOnly"),
    };
}
