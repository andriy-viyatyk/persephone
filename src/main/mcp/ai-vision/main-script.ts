import * as electron from "electron";
import { shapeResult } from "ai-vision";
import { errMessage } from "../../../shared/utils";
import { compileScriptBody } from "../../../shared/script-compiler";
import { boardDownloadService } from "../../board/board-download-service";
import { getBoardRegistrationSnapshot } from "../../board/board-protocol-service";
import { networkLogs } from "../../network/network-logger";
import { downloadService } from "../../downloads/download-service";
import { openWindows } from "../../windows/open-windows";
import { publishedBoardsService } from "../../board/published-boards-service";
import { boardCatalogResults } from "../../board-catalog/board-catalog-results";
import { catalogSourceService } from "../../catalog/catalog-source-service";
import { boardCheckoutService } from "../../board-catalog/board-checkout";
import { boardPublishService } from "../../board-catalog/board-publish";
import { boardReleaseService } from "../../board-catalog/board-release";
import { torService } from "../../network/tor-service";
import { capabilityRouter } from "../../capability/capability-router";

export const MAIN_SCRIPT_TIMEOUT_MS = 10_000;

export interface MainConsoleLogEntry {
    level: "log" | "error" | "warn" | "info";
    args: string[];
    timestamp: number;
}

export interface MainScriptResult {
    result: unknown;
    isError: boolean;
    timedOut?: boolean;
    /** `result` was cut; the counts say how much is missing. */
    truncated?: boolean;
    totalLength?: number;
    shown?: number;
    total?: number;
    consoleLogs: MainConsoleLogEntry[];
}

function serializeArg(arg: unknown): string {
    if (arg === undefined) return "undefined";
    if (arg === null) return "null";
    if (typeof arg === "string") return arg;
    if (typeof arg === "number" || typeof arg === "boolean" || typeof arg === "bigint") return String(arg);
    if (arg instanceof Error) return `${arg.name}: ${arg.message}`;
    try {
        return JSON.stringify(arg) ?? String(arg);
    } catch (error) {
        return errMessage(error, "Unserializable value");
    }
}

function createConsole(consoleLogs: MainConsoleLogEntry[]): Console {
    const write = (level: MainConsoleLogEntry["level"], args: unknown[]) => {
        consoleLogs.push({ level, args: args.map(serializeArg), timestamp: Date.now() });
    };
    return {
        log: (...args: unknown[]) => write("log", args),
        error: (...args: unknown[]) => write("error", args),
        warn: (...args: unknown[]) => write("warn", args),
        info: (...args: unknown[]) => write("info", args),
    } as Console;
}

async function evaluateMainScript(code: string, scope: Record<string, unknown>): Promise<unknown> {
    const { body, errorPosition } = await compileScriptBody(code);
    let evaluator: (...args: unknown[]) => Promise<unknown>;
    try {
        evaluator = new Function(...Object.keys(scope), `return (async function () { ${body}\n}).call(this);`) as
            (...args: unknown[]) => Promise<unknown>;
    } catch (error) {
        if (error instanceof SyntaxError && errorPosition) error.message += ` ${errorPosition}`;
        throw error;
    }
    return evaluator(...Object.values(scope));
}

function createScope(consoleLogs: MainConsoleLogEntry[]): Record<string, unknown> {
    const boardProtocol = {
        getRegistrations: getBoardRegistrationSnapshot,
    };
    const networkLogger = { ...networkLogs.forAgent };
    return {
        electron,
        openWindows,
        torService,
        downloadService,
        boardDownloadService,
        publishedBoardsService,
        catalogSourceService,
        boardCatalogResults,
        boardCheckoutService,
        boardPublishService,
        boardReleaseService,
        boardProtocol,
        networkLogger,
        capabilityRouter,
        console: createConsole(consoleLogs),
    };
}

type EvaluationOutcome =
    | { type: "value"; value: unknown }
    | { type: "error"; error: unknown }
    | { type: "timeout" };

export async function executeMainScript(code: string): Promise<MainScriptResult> {
    const consoleLogs: MainConsoleLogEntry[] = [];
    const evaluation = Promise.resolve().then(() => evaluateMainScript(code, createScope(consoleLogs)));
    const observed: Promise<EvaluationOutcome> = evaluation.then(
        value => ({ type: "value", value }),
        error => ({ type: "error", error }),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<EvaluationOutcome>(resolve => {
        timer = setTimeout(() => resolve({ type: "timeout" }), MAIN_SCRIPT_TIMEOUT_MS);
    });

    try {
        const outcome = await Promise.race([observed, timeout]);
        if (outcome.type === "timeout") {
            return {
                result: "Main-process script timed out after 10 seconds; an async evaluation may still be running because a JavaScript promise cannot be cancelled by Promise.race.",
                isError: true,
                timedOut: true,
                consoleLogs,
            };
        }
        if (outcome.type === "error") {
            return { result: errMessage(outcome.error), isError: true, consoleLogs };
        }
        return { ...shapeResult(outcome.value), isError: false, consoleLogs };
    } catch (error) {
        return { result: errMessage(error), isError: true, consoleLogs };
    } finally {
        if (timer !== undefined) clearTimeout(timer);
    }
}
