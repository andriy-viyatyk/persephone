import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { writeAggregateReport } from "../../../lib/aggregate-report.mjs";

const FILE = "tests/tools/made-up/a.test.mjs";

export default [
    test("the suite report keeps the failures it did not run and writes a copy for the run", async (ctx) => {
        // Every report file goes under this folder, never into integration-test/reports.
        const root = ctx.fixture("suite-reports");
        await rm(root, { recursive: true, force: true });
        await mkdir(path.join(root, "screenshots"), { recursive: true });
        await writeFile(path.join(root, "screenshots", "made up.png"), "png");
        const entry = (name) => ({ file: FILE, name });
        await writeFile(path.join(root, "last-failed.json"), JSON.stringify({ version: 1, failed: [entry("passes now"), entry("not selected"), entry("gone")] }));
        const result = (name, status, extra = {}) => ({ ...entry(name), status, durationMs: 1, ...extra });
        const summary = await writeAggregateReport([
            result("passes now", "passed"),
            result("unexpected", "unexpected-pass", { failure: { message: "made up", step: "", path: "", response: "", screenshots: ["screenshots/made up.png"] } }),
        ], {
            root, runId: "r1", target: "dev", startedAt: "2026-01-01T00:00:00.000Z",
            selection: [entry("passes now"), entry("unexpected")],
            tests: [entry("passes now"), entry("not selected"), entry("unexpected")],
        });

        const list = JSON.parse(await readFile(path.join(root, "last-failed.json"), "utf8")).failed;
        ctx.expect(list.map((item) => item.name).sort()).toEqual(["not selected", "unexpected"]);
        const latest = await readFile(path.join(root, "latest.md"), "utf8");
        // An expected failure that passed counts as a failure.
        ctx.expect(summary.failed).toBe(1);
        ctx.expect(latest).toContain("Failed: 1");
        ctx.expect(latest).toContain("1 saved failure was not part of this run");
        ctx.expect(latest).toContain(`- ${FILE} — gone`);
        const folder = path.join(root, "runs", "r1");
        const copy = await readFile(path.join(folder, "report.md"), "utf8");
        const links = [...copy.matchAll(/\]\(([^)]+)\)/g)].map((match) => decodeURI(match[1]));
        ctx.expect(links.length).toBe(1);
        await access(path.resolve(folder, links[0]));
        const payload = JSON.parse(await readFile(path.join(folder, "report.json"), "utf8"));
        await access(path.resolve(folder, payload.results.find((item) => item.failure).failure.screenshots[0]));
    }),
];
