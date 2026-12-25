import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { HostConfiguration } from "../ipc/test-host-protocol.js";
import { errMessage } from "../shared/utils.js";
import { isWholeFileName, normalizeTestFile, testIdentityKey } from "./test-identity.js";
import { EnvironmentStopError } from "./attention-policy.js";
import type { StorageStateRedactor } from "./storage-state-redaction.js";
import type { DownloadAttachment } from "./captured-downloads.js";
import { totals, type TestStatus } from "./run-summary.js";
import { savedNotRunText, updateSavedFailures } from "../shared/test-saved-failures.js";

export interface TestResult {
    file: string;
    name: string;
    status: TestStatus;
    durationMs: number;
    step?: string;
    error?: string;
    skipReason?: string;
    requirements?: string[];
    cleanupErrors?: string[];
    screenshots?: string[];
    attachments?: DownloadAttachment[];
    failureBundle?: string;
    captureErrors?: string[];
    reason?: string;
    attempts?: Array<{ attempt: number; status: "passed" | "failed"; error?: string; location?: string; step?: string }>;
    location?: string;
}

/** Every result field says whose text it holds, so a new field does not compile until it is classed. */
const RESULT_FIELDS: Record<keyof TestResult, "run" | "text" | "attempts"> = {
    file: "run", name: "run", status: "run", durationMs: "run", location: "run", requirements: "run", screenshots: "run", failureBundle: "run",
    step: "text", error: "text", skipReason: "text", reason: "text", cleanupErrors: "text", captureErrors: "text", attachments: "text",
    attempts: "attempts",
};
const RESULT_OWN = new Set(Object.entries(RESULT_FIELDS).filter(([, kind]) => kind === "run").map(([key]) => key));
const ATTEMPT_OWN = new Set(["attempt", "status", "location"]);

export function redactAttempts(value: unknown, redactor: StorageStateRedactor): unknown {
    return Array.isArray(value) ? value.map((attempt: object) => redactor.redactRecord(attempt, ATTEMPT_OWN)) : redactor.redact(value);
}

/** A copy for the report files; `result` is not changed. */
export function redactResult(result: TestResult, redactor: StorageStateRedactor): TestResult {
    const redacted = redactor.redactRecord(result, RESULT_OWN);
    return result.attempts ? { ...redacted, attempts: redactAttempts(result.attempts, redactor) as TestResult["attempts"] } : redacted;
}

export interface FailedIdentity { file: string; name: string; }
export interface RerunSelection { identities: FailedIdentity[]; }

export async function resolveLogDirectory(configuration: HostConfiguration): Promise<string> {
    if (configuration.logDirectory) return configuration.logDirectory;
    const target = await fs.stat(configuration.testPath);
    const parent = target.isDirectory() ? configuration.testPath : path.dirname(configuration.testPath);
    return path.join(parent, "test-results");
}

export async function readFailedSelection(directory: string): Promise<RerunSelection> {
    const filePath = path.join(directory, "last-failed.json");
    try {
        const value: unknown = JSON.parse(await fs.readFile(filePath, "utf8"));
        if (!value || typeof value !== "object" || !("version" in value) || value.version !== 1 || !("failed" in value) || !Array.isArray(value.failed)) throw new Error("expected version 1 and a failed array");
        const identities = value.failed.flatMap((item): FailedIdentity[] => item && typeof item === "object"
            && "file" in item && typeof item.file === "string"
            && "name" in item && typeof item.name === "string"
            ? [{ file: item.file, name: item.name }] : []);
        if (identities.length !== value.failed.length) throw new Error("failed entries must contain string file and name fields");
        return { identities };
    } catch (error) {
        if (error instanceof EnvironmentStopError) throw error;
        throw new Error(`Cannot read rerun selection ${filePath}: ${errMessage(error)}`, { cause: error });
    }
}

export async function prepareLogDirectory(directory: string, replaceDefault: boolean): Promise<void> {
    await fs.mkdir(directory, { recursive: true });
    if (!replaceDefault) return;
    // The saved rerun list stays until a run that planned tests replaces it.
    for (const entry of await fs.readdir(directory)) {
        if (entry !== "last-failed.json") await fs.rm(path.join(directory, entry), { recursive: true, force: true });
    }
}

type DiscoveredTests = Array<{ file: string; tests: Array<{ name: string }>; loadFailure?: unknown }>;
export type TestsOfFile = (file: string) => readonly string[] | "gone" | "unknown";

/** The tests of a saved entry's file, also for a file that this run did not discover. */
export function testsOf(discovered: DiscoveredTests): TestsOfFile {
    const files = new Map(discovered.map((group) => [identityKey(group.file, "<file>"), group]));
    return (file) => {
        const group = files.get(identityKey(file, "<file>"));
        if (group) return group.loadFailure ? "unknown" : group.tests.map(({ name }) => name);
        try { statSync(file); return "unknown"; }
        catch (error) {
            // Only a missing file is gone; one that cannot be read (a share that is offline) may come back.
            const { code } = error as NodeJS.ErrnoException;
            return code === "ENOENT" || code === "ENOTDIR" ? "gone" : "unknown";
        }
    };
}

export function selectForRerun(
    discovered: DiscoveredTests,
    selection: RerunSelection | undefined,
): { selected: Set<string> | undefined; stale: FailedIdentity[] } {
    if (!selection) return { selected: undefined, stale: [] };
    const files = new Map(discovered.map((group) => [identityKey(group.file, "<file>"), group]));
    const available = new Set(discovered.flatMap(({ file, tests }) => tests.map(({ name }) => identityKey(file, name))));
    const savedFileTests = testsOf(discovered);
    const selected = new Set<string>();
    const stale: FailedIdentity[] = [];
    for (const identity of selection.identities) {
        const group = files.get(identityKey(identity.file, "<file>"));
        // A file that still cannot load is in the run anyway.
        if (group?.loadFailure) continue;
        if (!group) {
            // A file that exists outside this run is neither stale nor selected.
            if (savedFileTests(identity.file) === "gone") stale.push(identity);
            continue;
        }
        if (isWholeFileName(identity.name)) {
            for (const descriptor of group.tests) selected.add(identityKey(group.file, descriptor.name));
            continue;
        }
        const key = identityKey(identity.file, identity.name);
        if (available.has(key)) selected.add(key);
        else stale.push(identity);
    }
    return { selected, stale };
}

export function matchesSelection(file: string, name: string, selected: Set<string> | undefined): boolean {
    return selected === undefined || selected.has(identityKey(file, name));
}

export async function writeReports(
    results: TestResult[],
    options: { directory: string; target: string; startedAt: string; stale: FailedIdentity[]; setupFailure?: unknown; retainedApp?: { pid: number; url: string }; environmentStop?: string; redactor?: StorageStateRedactor; rerunList?: { testsOf: TestsOfFile } },
): Promise<{ savedNotRun: number }> {
    await fs.mkdir(options.directory, { recursive: true });
    const summary = totals(results, Boolean(options.setupFailure));
    const saved = options.rerunList ? await readSavedList(options.directory) : undefined;
    const rerun = options.rerunList && saved
        ? updateSavedFailures({ saved, results, completed: !options.setupFailure && !options.environmentStop, keyOf: testIdentityKey, testsOf: options.rerunList.testsOf })
        : undefined;
    const savedNotRun = rerun?.notRun ?? 0;
    const { redactor } = options;
    const sanitizedResults = redactor ? results.map((result) => redactResult(result, redactor)) : results;
    const setupFailureText = options.setupFailure ? options.redactor?.scrub(errMessage(options.setupFailure)) ?? errMessage(options.setupFailure) : undefined;
    const environmentStopText = options.environmentStop ? options.redactor?.scrub(options.environmentStop) ?? options.environmentStop : undefined;
    const payload = {
        runAt: options.startedAt,
        target: options.target,
        summary,
        ...(savedNotRun ? { savedNotRun } : {}),
        ...(environmentStopText ? { environmentStop: environmentStopText } : {}),
        stale: options.stale,
        ...(setupFailureText ? { setupFailure: setupFailureText } : {}),
        ...(options.retainedApp ? { retainedApp: options.retainedApp } : {}),
        results: sanitizedResults,
    };
    const lines = ["# Persephone test report", "", `Run: ${markdown(options.startedAt)}`, `Target: ${markdown(options.target)}`, "", `Passed: ${summary.passed}  Failed: ${summary.failed}  Skipped: ${summary.skipped}  Not run: ${summary.notRun}  Expected failure: ${summary.expectedFailure}  Unexpected pass: ${summary.unexpectedPass}  Flaky: ${summary.flaky}`, ...(environmentStopText ? ["", `Environment stop: ${markdown(environmentStopText)}`, "A not-run test may already have changed state."] : []), ...(savedNotRun ? ["", savedNotRunText(savedNotRun)] : []), ""];
    for (const result of sanitizedResults) {
        lines.push(`## ${markdown(result.status.toUpperCase())}: ${markdown(result.name)}`, "", `File: \`${markdown(result.file)}\``, `Duration: ${result.durationMs} ms`);
        if (result.step) lines.push(`Step: ${markdown(result.step)}`);
        if (result.location) lines.push(`Location: \`${markdown(result.location)}\``);
        if (result.skipReason) lines.push(`Reason: ${markdown(result.skipReason)}`);
        if (result.reason) lines.push(`${result.status === "expected-failure" || result.status === "unexpected-pass" ? "Expected failure reason" : "Reason"}: ${markdown(result.reason)}`);
        if (result.error) lines.push("", "Error:", "", fenced(result.error));
        if (result.attempts?.length) lines.push("", "Attempts:", ...result.attempts.map((attempt) => `- ${attempt.attempt}: ${attempt.status}${attempt.error ? ` — ${markdown(attempt.error)}` : ""}${attempt.location ? ` (${markdown(attempt.location)})` : ""}`));
        if (result.cleanupErrors?.length) lines.push("", "Cleanup errors:", ...result.cleanupErrors.map((error) => `- ${markdown(error)}`));
        if (result.failureBundle) lines.push("", `Failure bundle: [${markdown(result.failureBundle)}](${encodeURI(result.failureBundle)})`);
        if (result.captureErrors?.length) lines.push("", "Capture errors:", ...result.captureErrors.map((error) => `- ${markdown(error)}`));
        if (result.screenshots?.length) lines.push("", "Screenshots:", ...result.screenshots.map((screenshot) => `- [${markdown(screenshot)}](${encodeURI(screenshot)})`));
        if (result.attachments?.length) lines.push("", "Downloads:", ...result.attachments.map((attachment) => {
            const label = markdown(attachment.suggestedFilename).replaceAll("\\", "\\\\").replaceAll("[", "\\[").replaceAll("]", "\\]");
            const href = attachment.path.split("/").map(encodeURIComponent).join("/");
            return `- [${label}](${href}) (${attachment.size} bytes)`;
        }));
        lines.push("");
    }
    if (options.stale.length) {
        lines.push("## Stale rerun identities", "", ...options.stale.map((item) => `- ${markdown(item.file)} — ${markdown(item.name)}`), "");
    }
    if (setupFailureText) lines.push("## Runner setup error", "", fenced(setupFailureText), "");
    if (options.retainedApp) lines.push(`Owned app retained after failure: PID ${options.retainedApp.pid}, MCP ${markdown(options.retainedApp.url)}`, "");
    await atomicWrite(path.join(options.directory, "report.json"), `${JSON.stringify(payload, null, 2)}\n`);
    await atomicWrite(path.join(options.directory, "report.md"), `${lines.join("\n")}\n`);
    if (rerun) await atomicWrite(path.join(options.directory, "last-failed.json"), `${JSON.stringify({ version: 1, failed: rerun.failed.map(({ file, name }) => ({ file: normalizeTestFile(file), name })) }, null, 2)}\n`);
    return { savedNotRun };
}

/** The saved list before this run; undefined when it exists but cannot be read, so that it is not overwritten. */
async function readSavedList(directory: string): Promise<FailedIdentity[] | undefined> {
    try { return (await readFailedSelection(directory)).identities; }
    catch (error) {
        if (((error as Error).cause as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return [];
        console.warn(`The saved list of failed tests was not updated. ${errMessage(error)}`);
        return undefined;
    }
}

function identityKey(file: string, name: string): string {
    return testIdentityKey({ file, name });
}

function markdown(value: unknown): string {
    return String(value ?? "").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll(/\s*\n\s*/g, " ");
}

function fenced(value: unknown): string {
    const text = String(value ?? "");
    const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));
    const fence = "`".repeat(longest + 1);
    return `${fence}\n${text}\n${fence}`;
}

async function atomicWrite(filePath: string, content: string): Promise<void> {
    const temporary = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
    await fs.writeFile(temporary, content, "utf8");
    await fs.rename(temporary, filePath);
}
