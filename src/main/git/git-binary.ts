import { execFile as execFileCallback } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { simpleGit, type SimpleGit, type SimpleGitOptions } from "simple-git";
import { app } from "electron";
import type { GitBinaryPreference, GitProbeReason, GitProbeResult } from "../../ipc/git-ipc";
import { isLinux, isWindows } from "../../shared/platform";
import { compareVersions } from "../../shared/version-utils";
import { findWindowsExecutable } from "../../shared/windows-executable-lookup";
import { getAppRootPath } from "../core/utils";
import { findLinuxExecutable } from "../os/linux-executable-lookup";
import { getTestGitConfigGlobal } from "../test-mode/git-config";
import { connectionEnvironment } from "./connection-environment";

const execFile = promisify(execFileCallback);
const MINIMUM_GIT_VERSION = "2.23.0";
/** A probe can fail for a moment (a busy machine, a scanner), so its failure is not kept for the session. */
const PROBE_RETRY_MS = 30_000;
const BASE_ALLOWED_ENV = ["GIT_OPTIONAL_LOCKS", "GIT_TERMINAL_PROMPT"] as const;
/** Maintenance stays in the foreground, so every Git process ends inside the lock that started it. */
const CATALOG_CONFIG = ["core.hooksPath=", "core.autocrlf=false", "maintenance.autoDetach=false", "gc.autoDetach=false"];

interface GitVersion {
    text: string;
}

interface BinaryDetection {
    path?: string;
    version?: GitVersion;
    reason?: GitProbeReason;
}

interface GitBinary {
    path: string;
    version: GitVersion;
    source: "system" | "bundled";
}

let preference: GitBinaryPreference = "auto";
let systemDetection: Promise<BinaryDetection> | undefined;
let bundledDetection: Promise<BinaryDetection> | undefined;

function bundledRoot(): string | undefined {
    if (process.arch !== "x64" || (!isWindows && !isLinux)) return undefined;
    if (app.isPackaged) {
        // In packaged builds resourcesPath is the parent of the unpacked git folder.
        return path.join(process.resourcesPath, "git");
    }
    return path.join(getAppRootPath(), ".cache", "dugite-git", isWindows ? "win32-x64" : "linux-x64");
}

function bundledExecutable(): string | undefined {
    const root = bundledRoot();
    if (!root) return undefined;
    // Not `cmd\git.exe`: that wrapper starts this program as a second process (about 50 ms for each command). This program adds
    // `usr\bin` (sh, ssh) to PATH itself; `bundledEnvironment` adds the rest.
    return isWindows ? path.join(root, "ucrt64", "bin", "git.exe") : path.join(root, "bin", "git");
}

function parseVersion(output: string): GitVersion | undefined {
    const match = output.match(/\bgit version\s+(\d+)\.(\d+)\.(\d+)(?:\.[^\s]+)?/i);
    if (!match) return undefined;
    // Number() drops leading zeros so `text` is always strict SemVer for compareVersions.
    return { text: [match[1], match[2], match[3]].map(Number).join(".") };
}

function isSupportedVersion(version: GitVersion): boolean {
    // compareVersions(current, latest) is 1 when `latest` is newer, so 1 means the minimum is newer than this Git.
    return compareVersions(version.text, MINIMUM_GIT_VERSION) <= 0;
}

/**
 * Variables simple-git's environment guard checks besides `GIT_*` (`GitEnvKeys` in `@simple-git/argv-parser`).
 * An explicitly supplied environment that still contains one of them makes simple-git throw unless it is allowed.
 */
const GUARDED_NON_GIT_ENV = new Set(["editor", "pager", "prefix", "ssh_askpass", "visual"]);

/**
 * The inherited environment without the variables simple-git guards. simple-git strips those itself only when no
 * environment is supplied; this module always supplies one, because `.env(name, value)` on an instance without an
 * environment object starts an empty one, and git would then run without PATH, HOME or USERPROFILE.
 */
function childEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const filtered: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(environment)) {
        const lower = key.toLowerCase();
        if (value === undefined || lower.startsWith("git_") || GUARDED_NON_GIT_ENV.has(lower)) continue;
        filtered[key] = value;
    }
    return filtered;
}

function bundledEnvironment(root: string, base = process.env): NodeJS.ProcessEnv {
    const environment = childEnvironment(base);
    if (isWindows) {
        const pathKey = Object.keys(environment).find((key) => key.toLowerCase() === "path") ?? "PATH";
        const prefix = [path.join(root, "ucrt64", "bin"), path.join(root, "ucrt64", "usr", "bin")].join(path.delimiter);
        environment[pathKey] = `${prefix}${path.delimiter}${environment[pathKey] ?? ""}`;
        environment.GIT_EXEC_PATH = path.join(root, "ucrt64", "libexec", "git-core");
    } else {
        environment.GIT_EXEC_PATH = path.join(root, "libexec", "git-core");
        environment.GIT_CONFIG_SYSTEM = path.join(root, "etc", "gitconfig");
        environment.GIT_TEMPLATE_DIR = path.join(root, "share", "git-core", "templates");
        environment.PREFIX = root;
    }
    return environment;
}

async function probeExecutable(executable: string, environment: NodeJS.ProcessEnv): Promise<BinaryDetection> {
    try {
        const result = await execFile(executable, ["--version"], { env: environment, windowsHide: true, timeout: 5000 });
        const version = parseVersion(result.stdout);
        if (!version) return { path: executable, reason: "probe-failed" };
        return { path: executable, version, ...(!isSupportedVersion(version) ? { reason: "system-too-old" as const } : {}) };
    } catch {
        return { path: executable, reason: "probe-failed" };
    }
}

async function detectSystemGit(): Promise<BinaryDetection> {
    const executable = isWindows ? findWindowsExecutable("git.exe") : isLinux ? findLinuxExecutable("git") : undefined;
    if (!executable) return { reason: "system-not-found" };
    return probeExecutable(executable, childEnvironment(process.env));
}

async function detectBundledGit(): Promise<BinaryDetection> {
    const root = bundledRoot();
    const executable = bundledExecutable();
    if (!root || !executable || !fs.existsSync(executable)) return { reason: "bundled-missing" };
    const result = await probeExecutable(executable, bundledEnvironment(root));
    // A bundle below the floor is a failed bundle probe, not a system-version error.
    if (result.version && !isSupportedVersion(result.version)) return { path: executable, reason: "probe-failed" };
    return result;
}

/** `forget` must drop only this promise: a preference change may have replaced it. */
function detectWithRetry(
    detect: () => Promise<BinaryDetection>,
    forget: (failed: Promise<BinaryDetection>) => void,
): Promise<BinaryDetection> {
    const detection = detect().catch((): BinaryDetection => ({ reason: "probe-failed" }));
    void detection.then((result) => {
        if (result.reason === "probe-failed") setTimeout(() => forget(detection), PROBE_RETRY_MS).unref();
    });
    return detection;
}

function getSystemDetection(): Promise<BinaryDetection> {
    systemDetection ??= detectWithRetry(detectSystemGit, (failed) => {
        if (systemDetection === failed) systemDetection = undefined;
    });
    return systemDetection;
}

function getBundledDetection(): Promise<BinaryDetection> {
    bundledDetection ??= detectWithRetry(detectBundledGit, (failed) => {
        if (bundledDetection === failed) bundledDetection = undefined;
    });
    return bundledDetection;
}

function usable(detection: BinaryDetection): detection is BinaryDetection & { path: string; version: GitVersion } {
    return !!detection.path && !!detection.version && isSupportedVersion(detection.version);
}

export function setGitBinaryPreference(value: unknown): void {
    const normalized: GitBinaryPreference = value === "system" || value === "bundled" ? value : "auto";
    if (normalized === preference) return;
    preference = normalized;
    systemDetection = undefined;
    bundledDetection = undefined;
}

export async function probeGitBinary(): Promise<GitProbeResult> {
    const selectedPreference = preference;
    if (selectedPreference === "system") {
        const system = await getSystemDetection();
        return usable(system)
            ? { installed: true, source: "system", path: system.path, version: system.version.text }
            : { installed: false, reason: system.reason ?? "probe-failed", ...(system.version ? { systemVersion: system.version.text } : {}) };
    }

    if (selectedPreference === "bundled") {
        const bundled = await getBundledDetection();
        return usable(bundled)
            ? { installed: true, source: "bundled", path: bundled.path, version: bundled.version.text }
            : { installed: false, reason: bundled.reason ?? "bundled-missing" };
    }

    const system = await getSystemDetection();
    if (usable(system)) return { installed: true, source: "system", path: system.path, version: system.version.text };
    const bundled = await getBundledDetection();
    if (usable(bundled)) {
        return {
            installed: true,
            source: "bundled",
            path: bundled.path,
            version: bundled.version.text,
            fallbackReason: system.reason ?? "probe-failed",
            ...(system.reason === "system-too-old" && system.version ? { systemVersion: system.version.text } : {}),
        };
    }
    return {
        installed: false,
        reason: bundled.reason ?? "bundled-missing",
        fallbackReason: system.reason ?? "probe-failed",
        ...(system.reason === "system-too-old" && system.version ? { systemVersion: system.version.text } : {}),
    };
}

async function selectedWorkingCopyBinary(): Promise<GitBinary> {
    const selectedPreference = preference;
    if (selectedPreference !== "bundled") {
        const system = await getSystemDetection();
        if (usable(system)) return { path: system.path, version: system.version, source: "system" };
        if (selectedPreference === "system") throw new Error(`System Git is unavailable: ${system.reason ?? "probe-failed"}`);
    }

    const bundled = await getBundledDetection();
    if (usable(bundled)) return { path: bundled.path, version: bundled.version, source: "bundled" };
    throw new Error(`Bundled Git is unavailable: ${bundled.reason ?? "bundled-missing"}`);
}

/** The child environment both runners start Git with; `bundledRootDirectory` is set for the bundled Git. */
function gitEnvironment(bundledRootDirectory: string | undefined): NodeJS.ProcessEnv {
    const environment = bundledRootDirectory ? bundledEnvironment(bundledRootDirectory) : childEnvironment(process.env);
    const testGlobalConfig = getTestGitConfigGlobal();
    if (testGlobalConfig) environment.GIT_CONFIG_GLOBAL = testGlobalConfig;
    return environment;
}

function catalogVariables(options: { noLazyFetch?: boolean; indexFile?: string }): Record<string, string> {
    return {
        GIT_TERMINAL_PROMPT: "0",
        ...(options.noLazyFetch ? { GIT_NO_LAZY_FETCH: "1" } : {}),
        ...(options.indexFile ? { GIT_INDEX_FILE: options.indexFile } : {}),
    };
}

function createGit(
    dir: string,
    binary: GitBinary,
    options: Partial<SimpleGitOptions> = {},
    catalog = false,
    noLazyFetch = false,
): SimpleGit {
    const root = binary.source === "bundled" ? bundledRoot() : undefined;
    const isBundled = !!root;
    const testGlobalConfig = getTestGitConfigGlobal();
    const allowEnvironment: string[] = [...BASE_ALLOWED_ENV];
    if (testGlobalConfig) allowEnvironment.push("GIT_CONFIG_GLOBAL");
    if (noLazyFetch) allowEnvironment.push("GIT_NO_LAZY_FETCH");
    allowEnvironment.push("GIT_INDEX_FILE");
    if (isBundled) allowEnvironment.push("GIT_EXEC_PATH");
    if (isBundled && isLinux) allowEnvironment.push("GIT_CONFIG_SYSTEM", "GIT_TEMPLATE_DIR", "PREFIX");
    if (!catalog) allowEnvironment.push("GIT_EDITOR", "GIT_SEQUENCE_EDITOR");

    // simple-git 4 rejects a custom binary path containing a space (for example under "Program Files") unless this
    // is set. Persephone chooses the path itself: the system git found on PATH or its own bundled tree.
    const unsafe: NonNullable<SimpleGitOptions["unsafe"]> = { allowUnsafeCustomBinary: true };
    if (isBundled && isWindows) unsafe.allowUnsafeExec = true;
    if (isBundled && isLinux) {
        unsafe.allowUnsafeExec = true;
        unsafe.allowUnsafeConfigPaths = true;
        unsafe.allowUnsafeTemplateDir = true;
    }
    if (!catalog) unsafe.allowUnsafeEditor = true;
    if (testGlobalConfig) unsafe.allowUnsafeConfigPaths = true;
    if (catalog) unsafe.allowUnsafeHooksPath = true;
    // Board checkouts pass --git-dir=<catalog.git> and --work-tree=<board root>, which simple-git refuses unless this
    // is set. Catalog code builds both paths itself (data folder and the install registry), never from user input.
    if (catalog) unsafe.allowUnsafeConfigPaths = true;
    // Only Git on the user's own repositories connects with the user's programs.
    const connection = catalog ? undefined : connectionEnvironment();
    if (connection) {
        allowEnvironment.push(...connection.allowEnvironment);
        Object.assign(unsafe, connection.unsafe);
    }

    const git = simpleGit(dir, {
        ...options,
        binary: binary.path,
        allowEnvironment,
        unsafe,
        ...(catalog ? { config: [...CATALOG_CONFIG] } : {}),
    });
    // A fresh object per instance: later `.env(name, value)` calls add to it.
    const environment = gitEnvironment(root);
    if (connection) Object.assign(environment, connection.variables);
    git.env(environment);
    return git;
}

export async function workingCopyGit(dir: string, options?: Partial<SimpleGitOptions>): Promise<SimpleGit> {
    const binary = await selectedWorkingCopyBinary();
    // simple-git and the start of a process look at the folder synchronously, so an unreachable share would block main.
    // Last, because the first detection of Git takes long enough for a share to go away.
    await fs.promises.stat(dir);
    const git = createGit(dir, binary, options);
    git.env("GIT_TERMINAL_PROMPT", "0");
    return git;
}

export interface CatalogGitOptions {
    noLazyFetch?: boolean;
    indexFile?: string;
    abort?: AbortSignal;
    input?: (args: readonly string[]) => string | Buffer | undefined;
}

async function catalogBinary(): Promise<GitBinary> {
    const bundled = await getBundledDetection();
    if (!usable(bundled)) throw new Error(`Bundled Git is unavailable: ${bundled.reason ?? "bundled-missing"}`);
    return { path: bundled.path, version: bundled.version, source: "bundled" };
}

/** What starts catalog Git without simple-git: the same program, environment and configuration as `catalogGit`. */
export async function catalogGitLaunch(options: { noLazyFetch?: boolean; indexFile?: string }): Promise<{
    executable: string; environment: NodeJS.ProcessEnv; config: string[];
}> {
    const binary = await catalogBinary();
    return {
        executable: binary.path,
        environment: { ...gitEnvironment(bundledRoot()), ...catalogVariables(options) },
        config: CATALOG_CONFIG.flatMap((entry) => ["-c", entry]),
    };
}

export async function catalogGit(dir: string, options: CatalogGitOptions = {}): Promise<SimpleGit> {
    const git = createGit(dir, await catalogBinary(), {
        trimmed: false,
        ...(options.abort ? { abort: options.abort } : {}),
        ...(options.input ? { input: options.input } : {}),
    }, true, options.noLazyFetch === true);
    for (const [name, value] of Object.entries(catalogVariables(options))) git.env(name, value);
    return git;
}
