import { spawn } from "node:child_process";
import { REPOSITORY_ROOT } from "./config.mjs";
import { startHttpFixtures } from "./http-fixtures.mjs";

/**
 * What the workers of one run hold while it runs: the fixture servers and the product runners. `buffered`: more than
 * one worker runs, so the output of a product runner is collected and printed as one block.
 */
export function createWorkerPool({ buffered, shutdownTimeout }) {
    const children = new Set();
    const fixtureServers = [];
    let stopped = false;

    return {
        buffered,
        async startFixtures(worker) {
            fixtureServers.push(await startHttpFixtures({ port: worker.ports.http, httpsPort: worker.ports.https, closeTimeout: shutdownTimeout }));
        },
        /** Run a product runner to its end; `output` holds both streams when buffered. */
        async runProduct(executable, args, env) {
            // Ctrl+C while the profile was being prepared: nothing may start after `stopAll`.
            if (stopped) return { exitCode: 1, output: Buffer.alloc(0) };
            const child = spawn(executable, args, {
                cwd: REPOSITORY_ROOT, env, windowsHide: true,
                stdio: buffered ? ["ignore", "pipe", "pipe"] : "inherit",
            });
            children.add(child);
            const chunks = [];
            child.stdout?.on("data", (chunk) => chunks.push(chunk));
            child.stderr?.on("data", (chunk) => chunks.push(chunk));
            const closed = new Promise((resolve) => child.once("close", resolve));
            try {
                const exitCode = await new Promise((resolve, reject) => {
                    child.once("error", reject);
                    child.once("exit", (code, signal) => resolve(signal ? 1 : code ?? 1));
                });
                if (buffered) {
                    // A process that outlives the runner can hold the pipes open.
                    let timer;
                    await Promise.race([closed, new Promise((resolve) => { timer = setTimeout(resolve, shutdownTimeout); })]);
                    clearTimeout(timer);
                    child.stdout.destroy();
                    child.stderr.destroy();
                }
                return { exitCode, output: Buffer.concat(chunks) };
            } finally {
                children.delete(child);
            }
        },
        /** Stop the product runners that this run started, and nothing else. */
        stopAll() {
            stopped = true;
            for (const child of children) child.kill();
        },
        async close() {
            const outcomes = await Promise.allSettled(fixtureServers.splice(0).map((server) => server.close()));
            const failure = outcomes.find((outcome) => outcome.status === "rejected");
            if (failure) throw failure.reason;
        },
    };
}
