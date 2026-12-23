import path from "node:path";
import { DEFAULT_TEST_TIMEOUT_MS, isTestInstanceOption, type TestRunOptions } from "../../ipc/test-host-protocol";
import { normalizeWindowName } from "../windows/window-names";
import { errMessage } from "../../shared/utils";
import { isAutomaticRequirement } from "../../shared/test-requirements";

export interface TestControllerArguments extends TestRunOptions {
    mcpPort?: number;
}

export interface InitSuiteArguments {
    destination: string;
}

export function parseInitSuiteArguments(args: string[], cwd = process.cwd()): InitSuiteArguments | undefined {
    let destination: string | undefined;
    let testMarkerSeen = false;

    for (let index = 0; index < args.length; index += 1) {
        const argument = args[index];
        if (argument === "--init" || argument.startsWith("--init=")) {
            if (destination !== undefined) throw new Error("Duplicate --init option.");
            const value = argument === "--init" ? args[++index] : argument.slice("--init=".length);
            if (!value || value.startsWith("--")) throw new Error("--init requires a destination folder path.");
            destination = path.resolve(cwd, value);
        } else if (argument === "--test") {
            if (testMarkerSeen) throw new Error("Duplicate --test marker with --init.");
            testMarkerSeen = true;
        } else {
            throw new Error(`Unexpected argument with --init: ${argument}`);
        }
    }

    return destination === undefined ? undefined : { destination };
}

/** Mutable parse state the option rows write into. */
interface ControllerState {
    testPath?: string;
    attach: boolean;
    logFile?: string;
    logDirectory?: string;
    rerunFailed: boolean;
    testSelection?: string;
    testSetup?: string;
    timeoutScale: number;
    keepOpen: boolean;
    mcpPort?: number;
    withTags: string[];
    retries: number;
    testTimeout: number;
    grep?: string;
    reporter: TestControllerArguments["reporter"];
    window?: string;
    windowName?: string;
    summaryOnly: boolean;
    desktop?: string;
}

interface ControllerOption {
    name: string;
    /** False for the bare switches (`--attach`, `--keep-open`, `--summary-only`, `--rerun-failed`). */
    takesValue: boolean;
    apply(state: ControllerState, value: string | undefined, cwd: string): void;
}

/** A missing value or one that looks like the next flag is rejected with `message`. */
function requireValue(value: string | undefined, message: string): string {
    if (!value || value.startsWith("--")) throw new Error(message);
    return value;
}

function requireSafeInteger(value: string | undefined, message: string): number {
    if (!value || value.startsWith("--") || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error(message);
    return Number(value);
}

const CONTROLLER_OPTIONS: readonly ControllerOption[] = [
    { name: "--test", takesValue: true, apply: (state, value, cwd) => { state.testPath = path.resolve(cwd, requireValue(value, "--test requires a file or folder path.")); } },
    { name: "--attach", takesValue: false, apply: (state) => { state.attach = true; } },
    { name: "--desktop", takesValue: true, apply: (state, value) => { state.desktop = requireValue(value, "--desktop requires a virtual desktop number or exact name."); } },
    { name: "--log", takesValue: true, apply: (state, value, cwd) => { state.logFile = path.resolve(cwd, requireValue(value, "--log requires a file path.")); } },
    { name: "--log-dir", takesValue: true, apply: (state, value, cwd) => { state.logDirectory = path.resolve(cwd, requireValue(value, "--log-dir requires a folder path.")); } },
    { name: "--rerun-failed", takesValue: false, apply: (state) => { state.rerunFailed = true; } },
    { name: "--retries", takesValue: true, apply: (state, value) => { state.retries = requireSafeInteger(value, "--retries requires a non-negative safe integer."); } },
    { name: "--test-timeout", takesValue: true, apply: (state, value) => { state.testTimeout = requireSafeInteger(value, "--test-timeout requires a non-negative safe integer."); } },
    {
        name: "--grep", takesValue: true, apply: (state, value) => {
            const pattern = requireValue(value, "--grep requires a regular expression.");
            try { new RegExp(pattern); } catch { throw new Error("--grep requires a valid JavaScript regular expression."); }
            state.grep = pattern;
        },
    },
    { name: "--window", takesValue: true, apply: (state, value) => { state.window = requireValue(value, "--window requires a window index or title substring."); } },
    {
        name: "--window-name", takesValue: true, apply: (state, value) => {
            const name = requireValue(value, "--window-name requires a name.");
            try { state.windowName = normalizeWindowName(name); }
            catch (error) { throw new Error(`Invalid --window-name: ${errMessage(error)}`, { cause: error }); }
        },
    },
    {
        name: "--reporter", takesValue: true, apply: (state, value) => {
            const reporter = requireValue(value, "--reporter requires a value (human or json-lines).");
            if (reporter !== "human" && reporter !== "json-lines") throw new Error(`Unsupported --reporter value: ${reporter}. Expected human or json-lines.`);
            state.reporter = reporter;
        },
    },
    { name: "--summary-only", takesValue: false, apply: (state) => { state.summaryOnly = true; } },
    { name: "--test-selection", takesValue: true, apply: (state, value, cwd) => { state.testSelection = path.resolve(cwd, requireValue(value, "--test-selection requires a JSON file path.")); } },
    { name: "--test-setup", takesValue: true, apply: (state, value, cwd) => { state.testSetup = path.resolve(cwd, requireValue(value, "--test-setup requires a module path.")); } },
    {
        name: "--with", takesValue: true, apply: (state, value) => {
            const list = requireValue(value, "--with requires a comma-separated list of tags.");
            const tags = list.split(",").map((tag) => tag.trim());
            state.withTags = tags;
            if (tags.some((tag) => !tag) || new Set(tags).size !== tags.length) throw new Error("--with requires unique non-empty comma-separated tags.");
            if (tags.includes("launch")) throw new Error("--with does not accept the built-in launch requirement tag.");
            const automaticTag = tags.find(isAutomaticRequirement);
            if (automaticTag) throw new Error(`--with does not accept the automatic ${automaticTag} requirement tag.`);
        },
    },
    {
        // Reads the value even when absent and does not reject a `--` value; only the number check applies.
        name: "--timeout-scale", takesValue: true, apply: (state, value) => {
            state.timeoutScale = Number(value);
            if (!value || !Number.isFinite(state.timeoutScale) || state.timeoutScale <= 0) throw new Error("--timeout-scale must be a positive finite number.");
        },
    },
    { name: "--keep-open", takesValue: false, apply: (state) => { state.keepOpen = true; } },
    {
        // Same as --timeout-scale: no `--` rejection.
        name: "--mcp-port", takesValue: true, apply: (state, value) => {
            const port = Number(value);
            state.mcpPort = port;
            if (!/^\d+$/.test(value ?? "") || !Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("--mcp-port must be an integer from 1024 to 65535.");
        },
    },
];

/** One matcher for detection and parsing: bare switches match only bare; value options match `--name` and `--name=value`. */
function findOption(argument: string): ControllerOption | undefined {
    return CONTROLLER_OPTIONS.find((option) => argument === option.name || (option.takesValue && argument.startsWith(`${option.name}=`)));
}

export function hasTestControllerArguments(args: string[]): boolean {
    return args.some((argument) => findOption(argument) !== undefined || (argument.startsWith("--test-") && !isTestInstanceOption(argument)));
}

export function parseTestControllerArguments(args: string[], cwd = process.cwd()): TestControllerArguments | undefined {
    if (!hasTestControllerArguments(args)) return undefined;
    const state: ControllerState = {
        attach: false, rerunFailed: false, timeoutScale: 1, keepOpen: false, withTags: [], retries: 0,
        testTimeout: DEFAULT_TEST_TIMEOUT_MS, reporter: "human", summaryOnly: false,
    };
    const seen = new Set<string>();
    for (let index = 0; index < args.length; index += 1) {
        const argument = args[index];
        const option = findOption(argument);
        if (option) {
            if (seen.has(option.name)) throw new Error(`Duplicate ${option.name} option.`);
            seen.add(option.name);
            let value: string | undefined;
            if (option.takesValue) value = argument === option.name ? args[++index] : argument.slice(option.name.length + 1);
            option.apply(state, value, cwd);
        } else if (isTestInstanceOption(argument)) {
            continue;
        } else if (argument.startsWith("--test-")) throw new Error(`Unknown test option: ${argument}`);
        else throw new Error(`Unexpected argument in test mode: ${argument}`);
    }
    const { testPath, attach, logFile, logDirectory, rerunFailed, testSelection, testSetup, timeoutScale, keepOpen, mcpPort, retries, testTimeout, grep, reporter, window, windowName, summaryOnly, desktop } = state;
    const withTags = state.withTags;
    if (testPath === undefined) throw new Error("Test-mode options require --test <file-or-folder>.");
    if (logFile && logDirectory) throw new Error("--log and --log-dir cannot be combined.");
    if (logFile && rerunFailed) throw new Error("--log cannot be combined with --rerun-failed.");
    if (attach && (keepOpen || mcpPort !== undefined)) throw new Error("--attach cannot be combined with --keep-open or --mcp-port.");
    if (attach && desktop !== undefined) throw new Error("--attach cannot be combined with --desktop.");
    if (window !== undefined && !attach) throw new Error("--window requires --attach.");
    if (windowName !== undefined && !attach) throw new Error("--window-name requires --attach.");
    if (windowName !== undefined && window !== undefined) throw new Error("--window-name cannot be combined with --window.");
    if (summaryOnly && reporter === "json-lines") throw new Error("--summary-only applies only to human output and cannot be combined with --reporter json-lines.");
    return { testPath, attach, cwd, logFile, logDirectory, rerunFailed, testSelection, testSetup, with: withTags, timeoutScale, keepOpen, mcpPort, retries, testTimeout, grep, reporter, window, windowName, summaryOnly, desktop };
}
