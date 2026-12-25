import assert from "node:assert/strict";
import { errMessage } from "../shared/utils.js";
import { isAppStandIn } from "./app-proxy.js";
import { AppExitedError } from "./app-exit.js";
import { EnvironmentStopError } from "./attention-policy.js";
import { isRequestTimeout } from "./client.js";
import { observeRejection, regexTest, safePreview } from "./expect.js";
import { LifetimeError } from "./test-timeout.js";
import type { ContextExpectOptions, Expect } from "./poll-expect.js";

/** What `expect.rejects` asks of the caught value. */
export interface RejectionExpectation { message?: string | RegExp; code?: string; }

/** Owns the rule of what counts as the expected failure. */
export function createExpectRejects(dependencies: ContextExpectOptions): Expect["rejects"] {
    return ((fn: () => unknown, expected: RejectionExpectation = {}) => {
        validate(fn, expected);
        const stack = new Error().stack ?? ""; // The test line, for the report's location.
        return dependencies.track("expect.rejects", () => run(dependencies, fn, expected, stack), stack);
    }) as Expect["rejects"];
}

/** Wrong arguments throw at once, before anything is tracked. */
function validate(fn: unknown, expected: unknown): void {
    // A stand-in is a function too, so it is refused before the type test.
    if (isAppStandIn(fn) || typeof fn !== "function") {
        observeRejection(fn);
        throw new TypeError("expect.rejects needs a function that makes the call, as in ctx.expect.rejects(() => ctx.app.pages.all).");
    }
    if (expected === null || typeof expected !== "object" || Array.isArray(expected)) throw new TypeError("expect.rejects options must be an object with only message and code.");
    const unknown = Object.keys(expected).find((key) => key !== "message" && key !== "code");
    if (unknown) throw new TypeError(`expect.rejects does not know the option '${unknown}'. Supported options: message, code.`);
    const { message, code } = expected as { message?: unknown; code?: unknown };
    if (message !== undefined && !(message instanceof RegExp) && (typeof message !== "string" || !message)) throw new TypeError("expect.rejects message must be a non-empty string or a RegExp.");
    if (code !== undefined && (typeof code !== "string" || !code)) throw new TypeError("expect.rejects code must be a non-empty string.");
}

async function run(dependencies: ContextExpectOptions, fn: () => unknown, expected: RejectionExpectation, stack: string): Promise<unknown> {
    dependencies.check();
    const scrub = (text: string) => dependencies.log?.redactor.scrub(text) ?? text;
    const expectation = expectationText(expected);
    const step = scrub(`assert rejects ${expectation}`.trimEnd());
    const wanted = `Expected the call to reject${expectation && ` ${expectation}`}`;
    let returned: unknown;
    try {
        returned = await fn();
    } catch (error) {
        dependencies.check(); // An ended test accepts nothing.
        dependencies.setStep(step);
        const matches = matchesExpectation(error, expected);
        // The run cannot go on: never the expected failure.
        if (error instanceof EnvironmentStopError || error instanceof LifetimeError) throw error;
        // A dead or silent app is the expected failure only when the test names it.
        if ((error instanceof AppExitedError || isRequestTimeout(error)) && !(expected.message !== undefined && matches)) throw error;
        if (matches) return error;
        const lines = [wanted, `Actual message: ${errMessage(error)}`];
        if (expected.code !== undefined) {
            const code = codeOf(error);
            lines.push(`Actual code: ${code === undefined ? "none" : safePreview(code)}`);
        }
        throw failure(dependencies, scrub(lines.join("\n")), expected, stack, error);
    }
    dependencies.check();
    dependencies.setStep(step);
    throw failure(dependencies, `${scrub(wanted)}, but it returned: ${preview(dependencies, returned)}`, expected, stack);
}

function expectationText({ message, code }: RejectionExpectation): string {
    const parts: string[] = [];
    if (message !== undefined) parts.push(`message ${message instanceof RegExp ? "matching" : "containing"} ${safePreview(message)}`);
    if (code !== undefined) parts.push(`code ${safePreview(code)}`);
    return parts.length ? `with ${parts.join(" and ")}` : "";
}

function codeOf(error: unknown): unknown {
    return error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
}

function matchesExpectation(error: unknown, { message, code }: RejectionExpectation): boolean {
    if (code !== undefined && codeOf(error) !== code) return false;
    if (message === undefined) return true;
    return message instanceof RegExp ? regexTest(errMessage(error), message) : errMessage(error).includes(message);
}

/** The returned value, redacted and cut. A stand-in is never read. */
function preview(dependencies: ContextExpectOptions, value: unknown): string {
    if (isAppStandIn(value)) return "an app stand-in";
    const redactor = dependencies.log?.redactor;
    if (!redactor) return safePreview(value);
    try { return safePreview(redactor.redact(value)); }
    catch { return redactor.scrub(safePreview(value)); } // A cycle.
}

function failure(dependencies: ContextExpectOptions, message: string, expected: RejectionExpectation, stack: string, cause?: unknown): Error {
    const error = new assert.AssertionError({ message, expected, operator: "rejects" });
    if (cause !== undefined) error.cause = cause;
    error.stack = `${error.name}: ${error.message}\n${stack.split("\n").slice(1).join("\n")}`;
    dependencies.markFailure(error);
    return error;
}
