/** What one test with Git counts when modules are ordered by size (measured 2026-12-25: about 40 s against 3 s). */
const GIT_TEST_WEIGHT = 10;

/**
 * Which app starts run, and in what order. A stage is one app start: `{ id, moduleId, tests, alone }`.
 *
 * With one worker there is one stage for each module, in selection order. With more, a module whose tests are both
 * shared and alone becomes two stages, the shared stages are sorted by size and run side by side, and every alone
 * stage runs after them on worker 1. No file or process work happens here.
 */
export function planStages(tests, { workers, isSkipped, keepOpen }) {
    const modules = new Map();
    for (const test of tests) {
        const list = modules.get(test.area) ?? [];
        list.push(test);
        modules.set(test.area, list);
    }
    const runnable = (stage) => stage.tests.filter((test) => !isSkipped(test)).length;
    const size = (stage) => stage.tests.reduce((sum, test) => sum + (isSkipped(test) ? 0 : test.requires.includes("git") ? GIT_TEST_WEIGHT : 1), 0);
    let stages = [];
    for (const [moduleId, moduleTests] of modules) {
        const alone = moduleTests.filter((test) => test.alone);
        if (workers > 1 && alone.length && alone.length < moduleTests.length) {
            stages.push({ id: moduleId, moduleId, tests: moduleTests.filter((test) => !test.alone), alone: false });
            stages.push({ id: `${moduleId}.alone`, moduleId, tests: alone, alone: true });
        } else {
            stages.push({ id: moduleId, moduleId, tests: moduleTests, alone: workers > 1 && alone.length > 0 });
        }
    }
    const lastRunnable = stages.findLast((stage) => runnable(stage) > 0);
    const keepOpenStage = keepOpen ? lastRunnable?.id : undefined;
    // One worker runs everything in selection order, also the modules that only report skipped tests.
    if (workers === 1) return { skipped: [], shared: stages, alone: [], keepOpenStage };
    const skipped = stages.filter((stage) => !runnable(stage));
    stages = stages.filter((stage) => runnable(stage));
    const kept = stages.find((stage) => stage.id === keepOpenStage);
    const shared = stages.filter((stage) => !stage.alone && stage !== kept).sort((a, b) => size(b) - size(a));
    const alone = [...stages.filter((stage) => stage.alone && stage !== kept), ...(kept ? [kept] : [])];
    return { skipped, shared, alone, keepOpenStage };
}

/**
 * Run a plan. `run(stage, worker)` records the results of a stage and never throws for a failed test or app.
 * `stopped()`: an interrupt or environment stop, after which `record(stage)` reports a stage without running it.
 * `mayContinue(worker)` lets a worker above 1 leave when memory is low.
 */
export async function runPlan(plan, workers, { run, record, stopped, mayContinue }) {
    const queue = [...plan.shared];
    const take = async (worker) => {
        while (queue.length && !stopped()) {
            if (worker.index > 1 && !await mayContinue(worker)) return;
            const stage = queue.shift();
            if (!stage) return;
            await run(stage, worker);
        }
    };
    for (const stage of plan.skipped) record(stage);
    const outcomes = await Promise.allSettled(workers.slice(0, Math.max(1, plan.shared.length)).map(take));
    const failure = outcomes.find((outcome) => outcome.status === "rejected");
    if (failure) throw failure.reason;
    for (const stage of queue.splice(0)) record(stage);
    for (const stage of plan.alone) {
        if (stopped()) record(stage);
        else await run(stage, workers[0]);
    }
}
