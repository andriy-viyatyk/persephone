import { test } from "../../../lib/context.mjs";

const pagePath = (pageId, member) => `pages[${JSON.stringify(pageId)}].${member}`;
const LONG_CALL = 60000;
const DIALOG = { dialog: true };

const closePages = async (ctx, pageIds) => {
    for (const pageId of new Set(pageIds.filter(Boolean))) {
        try {
            await ctx.call("pages.closePage", [pageId], DIALOG);
            const buttons = await ctx.call("dialogs[0].buttons", undefined, DIALOG).catch(() => undefined);
            const discard = buttons?.find((button) => /don't save|discard/i.test(button));
            if (discard) await ctx.call("dialogs[0].click", [discard], DIALOG);
        } catch {
            // Cleanup must not hide the original test failure.
        }
    }
};

/** The reply as the agent gets it: the runner's decoder hides runId, `_meta` and the truncation line. */
const raw = async (ctx, path, args, maxLength = 20000) => {
    const reply = await ctx._getClient().rawCall(path, args, { timeout: LONG_CALL, maxLength });
    const roles = reply._meta?.["persephone/blocks"] ?? [];
    const block = (role) => reply.content[roles.indexOf(role)]?.text;
    return {
        isError: reply.isError === true,
        pending: reply._meta?.["persephone/pending"],
        body: block("body"),
        truncated: block("truncated"),
        error: block("error"),
    };
};

const answerInput = async (ctx, message) => {
    await ctx.waitFor("dialogs[0].message", (value) => value === message, DIALOG);
    await ctx.call("dialogs[0].click", ["OK"], DIALOG);
};

const cancelDialog = (ctx) => ctx.call("dialogs[0].cancel", [], DIALOG).catch(() => {});

export default [
    test("script.result keeps the result when the script opens a dialog while it waits", async (ctx) => {
        const code = [
            'const first = await app.ui.input("US-2485 first", { value: "a" });',
            "await new Promise((resolve) => setTimeout(resolve, 3000));",
            'const second = await app.ui.input("US-2485 second", { value: "b" });',
            "return first?.value + second?.value;",
        ].join("\n");
        try {
            const started = await raw(ctx, "script.execute", [code]);
            const runId = started.pending?.runId;
            ctx.expect(Boolean(runId)).toBe(true);
            await answerInput(ctx, "US-2485 first");

            const waiting = await raw(ctx, "script.result", [runId]);
            ctx.expect(waiting.pending?.reason).toBe("dialog");
            ctx.expect(waiting.pending?.runId).toBe(runId);
            await answerInput(ctx, "US-2485 second");

            const done = await raw(ctx, "script.result", [runId]);
            ctx.expect(done.isError).toBe(false);
            ctx.expect(JSON.parse(done.body).text).toBe("ab");
        } finally {
            await cancelDialog(ctx);
        }
    }, { requires: ["launch"] }),

    test("a dialog-blocked call gives a runId and its result later, run once", async (ctx) => {
        const pageIds = [];
        try {
            const code = 'page.data.us2485Runs = (page.data.us2485Runs || 0) + 1; const r = await app.ui.input("US-2485 input", { value: "x" }); return "got:" + r?.value;';
            const page = await ctx.app.pages.addEditorPage("monaco", "javascript", "us-2485-dialog.js", code);
            pageIds.push(page.id);
            await ctx.app.pages.showPage(page.id);

            const blocked = await raw(ctx, pagePath(page.id, "runScript"), []);
            ctx.expect(blocked.pending?.kind).toBe("dialog");
            const runId = blocked.pending?.runId;
            ctx.expect(Boolean(runId)).toBe(true);
            await answerInput(ctx, "US-2485 input");

            const done = await raw(ctx, "script.result", [runId]);
            ctx.expect(done.body).toBe("got:x");
            ctx.expect((await raw(ctx, "script.result", [runId])).body).toBe("got:x");
            ctx.expect(await ctx.app.pages[page.id].data.us2485Runs).toBe(1);
            pageIds.push((await ctx.app.pages[page.id].grouped).id);
        } finally {
            await cancelDialog(ctx);
            await closePages(ctx, pageIds);
        }
    }, { requires: ["launch"] }),

    test("a call slower than the bridge window returns its value", async (ctx) => {
        const pageIds = [];
        try {
            const code = 'await new Promise((resolve) => setTimeout(resolve, 32000)); return "slow-done";';
            const page = await ctx.app.pages.addEditorPage("monaco", "javascript", "us-2485-slow.js", code);
            pageIds.push(page.id);
            await ctx.app.pages.showPage(page.id);

            ctx.expect(await ctx.call(pagePath(page.id, "runScript"), [], { timeout: LONG_CALL })).toBe("slow-done");
            pageIds.push((await ctx.app.pages[page.id].grouped).id);
        } finally {
            await closePages(ctx, pageIds);
        }
    }),

    test("a cut script result is read in full by runId without running again", async (ctx) => {
        const pageIds = [];
        try {
            const page = await ctx.app.pages.addEditorPage("monaco", "javascript", "us-2485-cut.js", "");
            pageIds.push(page.id);
            const code = 'page.data.us2485Runs = (page.data.us2485Runs || 0) + 1;\nreturn "x".repeat(5000) + "END";';

            const cut = await raw(ctx, "script.execute", [code, page.id], 1000);
            const runId = JSON.parse(cut.body).runId;
            ctx.expect(Boolean(runId)).toBe(true);
            ctx.expect(cut.truncated).toContain("script.result(");

            const full = JSON.parse((await raw(ctx, "script.result", [runId], 100000)).body);
            ctx.expect(full.text).toHaveLength(5003);
            ctx.expect(full.text).toMatch(/END$/);
            ctx.expect(await ctx.app.pages[page.id].data.us2485Runs).toBe(1);
        } finally {
            await closePages(ctx, pageIds);
        }
    }, { requires: ["launch"] }),

    test("script.execute refuses a page id that does not exist", async (ctx) => {
        let failure;
        try {
            await ctx.call("script.execute", ["return 1;", "us2485-no-such-page"]);
        } catch (error) {
            failure = error;
        }
        ctx.expect(failure?.message ?? "").toContain("No page with id");
    }),
];
