import { AsyncLocalStorage } from "node:async_hooks";
import { EnvironmentStopError } from "./attention-policy.js";

/** A failure the lifetime itself raises; `step` is what the report shows as the failing step. */
export class LifetimeError extends Error {
    constructor(message: string, readonly step: string) {
        super(message);
    }
}

export class TestTimeoutError extends LifetimeError {
    constructor(readonly timeout: number, step: string) {
        super(`Test timed out after ${timeout} ms; last step: ${step}`, step);
        this.name = "TestTimeoutError";
    }
}

/** A promise that remembers whether anything ever waited for it: `await`, `return` and `Promise.all` all call `then`. */
class HostOperation<T> extends Promise<T> {
    static get [Symbol.species]() { return Promise; }
    awaited = false;
    settled = false;
    label = "";
    stack = "";
    then<A = T, B = never>(onFulfilled?: ((value: T) => A | PromiseLike<A>) | null, onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null): Promise<A | B> {
        this.awaited = true;
        return super.then<A, B>(onFulfilled, onRejected);
    }
}

export class UnawaitedOperationError extends LifetimeError {
    constructor(operations: readonly { label: string; stack: string }[], stillRunningAfter?: number) {
        const more = operations.length > 3 ? ` and ${operations.length - 3} more` : "";
        const labels = operations.slice(0, 3).map((operation) => operation.label).join(", ") + more;
        const running = stillRunningAfter === undefined ? "" : ` Still running after ${stillRunningAfter} ms.`;
        super(`Operation not awaited: ${labels}. Add await before it (the body returned first).${running}`, operations[0].label);
        this.name = "UnawaitedOperationError";
        // The frames of the first operation, so the report's location is the line that lacks `await`.
        this.stack = [`${this.name}: ${this.message}`, ...operations[0].stack.split("\n").slice(1)].join("\n");
    }
}

interface LifetimeScope { owner: string; active: boolean; expiry?: TestTimeoutError; operations: HostOperation<unknown>[]; }

export interface TestLifetime {
    assertActive(): void;
    run<T>(callback: () => Promise<T>, getStep: () => string, owner?: string, timeout?: number): Promise<T>;
    runSetup<T>(owner: string, callback: () => Promise<T>): Promise<T>;
    /** Register a host operation of the public context surface, so a body that does not await it fails. */
    track<T>(label: string, start: () => Promise<T>, stack?: string): Promise<T>;
    trackRestart<T>(restart: Promise<T>): Promise<T>;
    waitForRestart(): Promise<void>;
}

export function contextEndedMessage(owner: string): string {
    return `This stand-in belongs to the ${owner} context, which has ended. Pass plain values (ids, URLs, flags) through module variables and re-read the page in the test with ctx.usePage or ctx.app.pages[…].`;
}

export function createTestLifetime(defaultTimeout: number, defaultOwner: string, drainLimit: number): TestLifetime {
    const scopes = new AsyncLocalStorage<LifetimeScope>();
    let restart: Promise<unknown> | undefined;
    const assertActive = (): void => {
        const scope = scopes.getStore();
        if (!scope) throw new Error(contextEndedMessage(defaultOwner));
        if (!scope.active) throw scope.expiry ?? new Error(contextEndedMessage(scope.owner));
    };
    const track = <T>(label: string, start: () => Promise<T>, stack?: string): Promise<T> => {
        const scope = scopes.getStore();
        if (!scope?.active) return start();
        let resolve!: (value: T | PromiseLike<T>) => void;
        let reject!: (reason: unknown) => void;
        const operation = new HostOperation<T>((onValue, onError) => { resolve = onValue; reject = onError; });
        operation.label = label;
        operation.stack = stack ?? new Error().stack ?? "";
        scope.operations.push(operation);
        const settled = () => { operation.settled = true; };
        // Not `operation.then`: that would count as awaited. This also handles a rejection nobody reads.
        void Promise.prototype.then.call(operation, settled, settled);
        start().then(resolve, reject);
        return operation;
    };
    /** Wait, at most `drainLimit`, so an abandoned operation does not run into the next test; true if one still runs. */
    const drain = async (operations: readonly HostOperation<unknown>[]): Promise<boolean> => {
        const running = operations.filter((operation) => !operation.settled);
        if (!running.length) return false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([Promise.allSettled(running), new Promise((resolve) => { timer = setTimeout(resolve, drainLimit); })]);
        clearTimeout(timer);
        return running.some((operation) => !operation.settled);
    };
    /** A body or hook that returned must have awaited every operation it started; one that threw keeps its own error. */
    const settle = async <T>(scope: LifetimeScope, result: Promise<T>, stopTimer?: () => void): Promise<T> => {
        const end = () => { stopTimer?.(); scope.active = false; };
        let value: T;
        try { value = await result; }
        catch (error) {
            if (!scope.expiry && !(error instanceof EnvironmentStopError)) { end(); await drain(scope.operations); }
            throw error;
        }
        // Taken before the drain, which itself waits on the operations.
        const stray = scope.operations.filter((operation) => !operation.awaited || !operation.settled);
        if (!stray.length) return value;
        end();
        const stillRunning = await drain(stray);
        throw new UnawaitedOperationError(stray, stillRunning ? drainLimit : undefined);
    };
    const run = async <T>(callback: () => Promise<T>, getStep: () => string, owner = "test", timeout = defaultTimeout): Promise<T> => {
        const scope: LifetimeScope = { owner, active: true, operations: [] };
        let timer: ReturnType<typeof setTimeout> | undefined;
        const body = scopes.run(scope, () => Promise.resolve().then(callback));
        // Observe late hook rejections when a timeout has already won the race.
        void body.catch((): undefined => undefined);
        if (timeout === 0) {
            try { return await settle(scope, body); }
            finally { scope.active = false; }
        }
        const timedOut = new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
                scope.expiry = new TestTimeoutError(timeout, getStep());
                scope.active = false;
                reject(scope.expiry);
            }, timeout);
        });
        const stopTimer = () => clearTimeout(timer);
        try { return await settle(scope, Promise.race([body, timedOut]), stopTimer); }
        finally {
            stopTimer();
            scope.active = false;
        }
    };
    return {
        assertActive,
        run,
        track,
        runSetup: async <T>(owner: string, callback: () => Promise<T>): Promise<T> => {
            const scope: LifetimeScope = { owner, active: true, operations: [] };
            try { return await settle(scope, scopes.run(scope, async () => await callback())); }
            finally { scope.active = false; }
        },
        trackRestart<T>(pending: Promise<T>): Promise<T> { restart = pending; return pending; },
        async waitForRestart() { if (restart) await restart; },
    };
}
