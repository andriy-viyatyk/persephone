import { createContext, type TestContext } from "./context.js";
import type { McpClient } from "./client.js";
import { beginPageOwnership } from "./browser-helpers.js";
import { EnvironmentStopError } from "./attention-policy.js";
import { captureFailure, type FailureCapture } from "./failure-bundle.js";
import type { RunSession } from "./run-session.js";
import { displayPath, testFileLocation } from "./source-location.js";
import { createTestLifetime, type TestLifetime } from "./test-timeout.js";
import { errMessage } from "../shared/utils.js";

type OwnershipSnapshot = Awaited<ReturnType<typeof beginPageOwnership>>;

export interface PhaseSpec {
    file: string;
    name: string;
    /** Present for test attempts; absent for file hooks, so no `attempt` key reaches `tests.log`. */
    attempt?: number;
    timeoutOverride?: number;
    lifetimeOwner: string;
}

export interface PhaseCapture {
    capture: FailureCapture;
    /** The wait for an in-flight restart failed; the caller decides where the note goes. */
    note?: string;
    /** `captureFailure` itself failed; the caller decides where the note goes. */
    captureError?: string;
}

/** The mechanics a test attempt and a file hook share: timeout, lifetime, context, baseline, setup, capture, location. */
export class ScopedPhase {
    readonly timeout: number;
    readonly lifetime: TestLifetime;
    readonly context: TestContext;
    readonly started = Date.now();
    baseline?: OwnershipSnapshot;

    constructor(private readonly session: RunSession, private readonly spec: PhaseSpec) {
        this.timeout = session.phaseTimeout(spec.timeoutOverride);
        this.lifetime = createTestLifetime(this.timeout, spec.lifetimeOwner, session.timeouts.request);
        this.context = createContext(session, this.lifetime, { file: spec.file, test: spec.name, profileDirectory: session.configuration.profileDirectory });
    }

    /** Identity assert, then take the page-ownership baseline unless one was passed in. */
    async begin(baseline?: OwnershipSnapshot): Promise<void> {
        const { session, spec } = this;
        this.baseline = baseline;
        await session.testWindow.assertIdentity(session.client);
        this.baseline ??= await beginPageOwnership(session.client, (event, details) => session.log.write({ event, file: spec.file, test: spec.name, ...(spec.attempt === undefined ? {} : { attempt: spec.attempt }), ...details }), session.testWindow);
    }

    /** The `--test-setup` module through `lifetime.runSetup(setupOwner, ...)`, or the plain context when none. */
    async setup(setupOwner: string, unavailableLabel: string): Promise<TestContext> {
        const { session, spec, context, lifetime } = this;
        const setup = session.setup;
        if (!setup) return context;
        const getClient = (): McpClient => {
            if (!session.currentClient) throw new Error(`MCP client is not available during ${unavailableLabel}.`);
            return session.client;
        };
        return lifetime.runSetup(setupOwner, () => setup(context, { file: spec.file, name: spec.name, profileDirectory: session.configuration.profileDirectory, attach: session.configuration.attach }, getClient, session.testWindow, lifetime));
    }

    /** Wait for an in-flight restart, then capture the failure (skipped after an environment stop or without a baseline/output directory). */
    async waitRestartThenCapture(caught: unknown, attemptNumber: number, restartFailureLabel: string): Promise<PhaseCapture> {
        const { session, spec, context } = this;
        const result: PhaseCapture = { capture: { screenshots: [], captureErrors: [] } };
        try { await this.lifetime.waitForRestart(); }
        catch (restartError) {
            if (restartError instanceof EnvironmentStopError) throw restartError;
            result.note = `App restart did not finish after ${restartFailureLabel}: ${errMessage(restartError)}`;
        }
        if (!(caught instanceof EnvironmentStopError) && this.baseline && session.outputDirectory) {
            try { result.capture = await captureFailure(session.client, this.baseline, session.outputDirectory, { file: spec.file, name: spec.name }, attemptNumber, this.started, context._state.pagesUnderTest(), context._state.sessionPages, session.log, session.testWindow, context._state.attachments); }
            catch (captureError) {
                if (captureError instanceof EnvironmentStopError) throw captureError;
                result.captureError = `Failure capture failed: ${errMessage(captureError)}`;
            }
        }
        return result;
    }

    /** `<relative file>:<line>` of the test-file frame in `thrown`, if any. */
    locationOf(thrown: unknown): string | undefined {
        const absolute = testFileLocation(thrown, this.spec.file);
        const line = absolute ? /:(\d+)$/.exec(absolute)?.[1] : undefined;
        return line ? `${displayPath(this.session.configuration.cwd, this.spec.file)}:${line}` : undefined;
    }
}

export function openPhase(session: RunSession, spec: PhaseSpec): ScopedPhase {
    return new ScopedPhase(session, spec);
}
