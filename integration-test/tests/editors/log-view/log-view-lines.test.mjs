import { appendFileSync } from "node:fs";
import { test } from "../../../lib/context.mjs";
import { menuRow } from "../../helpers/ui-parts.mjs";
import { closeNewManagedLogPage, closePage, openLogViewPage } from "../helpers.mjs";

const member = (pageId, name) => `pages[${JSON.stringify(pageId)}].${name}`;
const content = (ctx, pageId) => ctx.callText(member(pageId, "content"), undefined, { maxLength: 100000 });
const line = (entry) => JSON.stringify(entry);
const info = (id, text) => ({ id, type: "log.info", text });

const LOG_PAGE = "mcp-ui-log";
const WAIT = { timeout: 10000 };

async function pageIds(ctx) {
    return (await ctx.app.pages.all).map((page) => page.id);
}

/** Open a file whose exact text the test chooses. */
async function openRaw(ctx, name, text) {
    const filePath = ctx.fixture(`us-2628/${name}/events.log.jsonl`);
    await ctx.app.fs.write(filePath, text);
    const known = new Set(await pageIds(ctx));
    try {
        await ctx.app.pages.openFile(filePath);
    } catch (error) {
        // A file with an unanswered question is reported as an attention.
        ctx.expect(error.message).toContain("An inline Log View dialog is unanswered");
    }
    const id = (await pageIds(ctx)).find((value) => !known.has(value));
    await ctx.waitFor((active) => active.app.pages[id].editor.id, (editor) => editor === "log-view");
    return { id, filePath };
}

const entryCount = (ctx, pageId, expected) => ctx.waitFor(
    (active) => active.app.pages[pageId].editor.entryCount, (count) => count === expected, WAIT);

const screen = (ctx) => ctx.callText("window.screen.snapshot", [{ maxChars: 16000 }]);

const clickButton = (ctx, pageId, label) => ctx.call(
    "window.screen.click", [`[data-page-id="${pageId}"] [data-name="log-button-${label}"]`], { dialog: true });

/** A script that leaves a dialog waiting reports it as an attention, which `ctx.script` throws. */
async function runScript(ctx, source) {
    try {
        return await ctx.script(source);
    } catch (error) {
        ctx.expect(error.message).toContain("An inline Log View dialog is unanswered");
        return undefined;
    }
}

const PAUSE = "const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));";

function withManagedLog(run) {
    return async (ctx) => {
        const previous = await pageIds(ctx);
        try {
            await run(ctx);
        } finally {
            await closeNewManagedLogPage(ctx, previous);
        }
    };
}

export default [
    test("Log View lines: shows lines that another program appends", async (ctx) => {
        let page;
        try {
            page = await openLogViewPage(ctx, "us-2628/append", "events.log.jsonl", [info("a", "alpha"), info("b", "beta")]);
            await entryCount(ctx, page.id, 2);
            appendFileSync(page.filePath, `${line(info("c", "gamma"))}\n${line(info("d", "delta"))}\n`);
            await entryCount(ctx, page.id, 4);
            appendFileSync(page.filePath, `\n${line(info("e", "epsilon"))}`);
            await entryCount(ctx, page.id, 5);
            ctx.expect((await ctx.app.pages[page.id].editor.entries).map((entry) => entry.id)).toEqual(["a", "b", "c", "d", "e"]);
        } finally {
            if (page) await closePage(ctx, page.id);
        }
    }),

    test("Log View lines: keeps the list while a line is half written", async (ctx) => {
        let page;
        try {
            page = await openLogViewPage(ctx, "us-2628/half", "events.log.jsonl", [info("a", "alpha"), info("b", "beta")]);
            await entryCount(ctx, page.id, 2);
            const whole = line(info("c", "gamma"));
            appendFileSync(page.filePath, whole.slice(0, 20));
            await ctx.waitFor((active) => active.app.pages[page.id].editor.error,
                (error) => typeof error === "string" && error.includes("Line 3"), WAIT);
            ctx.expect(await ctx.app.pages[page.id].editor.entryCount).toBe(2);
            ctx.expect(await ctx.waitFor((active) => screen(active),
                (text) => text.includes("alpha") && text.includes("Line 3"))).toContain("beta");
            appendFileSync(page.filePath, `${whole.slice(20)}\n`);
            await entryCount(ctx, page.id, 3);
            ctx.expect(await ctx.app.pages[page.id].editor.error).toBe(null);
        } finally {
            if (page) await closePage(ctx, page.id);
        }
    }),

    test("Log View lines: shows the lines after a broken line", async (ctx) => {
        let page;
        try {
            page = await openRaw(ctx, "broken", `${line(info("a", "before the break"))}\noops\n${line(info("b", "after the break"))}\n`);
            await entryCount(ctx, page.id, 2);
            ctx.expect(await ctx.app.pages[page.id].editor.error).toContain("Line 2");
            const text = await ctx.waitFor((active) => screen(active),
                (value) => value.includes("before the break") && value.includes("after the break"));
            ctx.expect(text).toContain("Line 2");
        } finally {
            if (page) await closePage(ctx, page.id);
        }
    }),

    test("Log View lines: answers the dialog on its own line when ids repeat", async (ctx) => {
        let page;
        try {
            const first = line(info("1", "first run"));
            page = await openRaw(ctx, "repeat", `${first}\n${line({ id: "1", type: "input.buttons", title: "Pick", buttons: ["Yes"] })}\n`);
            await entryCount(ctx, page.id, 2);
            await clickButton(ctx, page.id, "Yes");
            const text = await ctx.waitFor((active) => content(active, page.id), (value) => value.includes('"button"'));
            const lines = text.split("\n");
            ctx.expect(lines[0]).toBe(first);
            ctx.expect(JSON.parse(lines[1]).button).toBe("Yes");
        } finally {
            if (page) await closePage(ctx, page.id);
        }
    }),

    test("Log View lines: keeps a changed line when the answer is written", async (ctx) => {
        let page;
        try {
            const dialog = (title) => `${line({ id: "q", type: "input.buttons", title, buttons: ["Yes"] })}\r\n`;
            page = await openRaw(ctx, "changed", dialog("Old title"));
            await entryCount(ctx, page.id, 1);
            await ctx.set(member(page.id, "content"), dialog("New title"));
            await clickButton(ctx, page.id, "Yes");
            const text = await ctx.waitFor((active) => content(active, page.id), (value) => value.includes('"button"'));
            ctx.expect(text).toContain("New title");
            ctx.expect(text.endsWith("\r\n")).toBe(true);
            ctx.expect(text.replaceAll("\r\n", "").includes("\n")).toBe(false);
        } finally {
            if (page) await closePage(ctx, page.id);
        }
    }),

    test("Log View lines: keeps CRLF and the final newline on push", async (ctx) => {
        let page;
        try {
            const first = `${line(info("a", "alpha"))}\r\n`;
            page = await openRaw(ctx, "crlf", first);
            await entryCount(ctx, page.id, 1);
            await ctx.app.pages[page.id].editor.push("pushed line");
            const text = await ctx.waitFor((active) => content(active, page.id), (value) => value.includes("pushed line"));
            ctx.expect(text.startsWith(first)).toBe(true);
            ctx.expect(text.endsWith("\r\n")).toBe(true);
            ctx.expect(text.replaceAll("\r\n", "").includes("\n")).toBe(false);
        } finally {
            if (page) await closePage(ctx, page.id);
        }
    }),

    test("Log View lines: drops a waiting change only for a changed line", withManagedLog(async (ctx) => {
        const text = await ctx.script(`${PAUSE}
            const p = ui.show.progress("A");
            const q = ui.show.progress("B");
            p.value = 10;
            q.value = 20;
            const log = app.pages.findPage(${JSON.stringify(LOG_PAGE)});
            log.content = log.content.replace('"label":"A"', '"label":"Z"');
            await pause(600);
            return log.content;`);
        const entries = String(text).split("\n").filter(Boolean).map((value) => JSON.parse(value));
        const progress = entries.filter((entry) => entry.type === "output.progress");
        ctx.expect(progress.map((entry) => entry.label)).toEqual(["Z", "B"]);
        ctx.expect(progress[0].value).toBe(undefined);
        ctx.expect(progress[1].value).toBe(20);
    })),

    test("Log View lines: cancels a dialog whose entry is removed", withManagedLog(async (ctx) => {
        const result = await runScript(ctx, `${PAUSE}
            const answer = ui.dialog.confirm("Continue?");
            const log = app.pages.findPage(${JSON.stringify(LOG_PAGE)});
            log.content = ${JSON.stringify(`${line(info("other", "other entry"))}\n`)};
            const settled = await Promise.race([answer, pause(2000).then(() => "pending")]);
            return settled === "pending" ? "pending" : "settled " + settled.button;`);
        ctx.expect(result).toBe("settled undefined");
    })),

    test("Log View lines: gives a grid filled later its columns", withManagedLog(async (ctx) => {
        await ctx.script(`${PAUSE}
            const grid = ui.show.grid([]);
            await pause(300);
            grid.data = [{ alphaField: 1 }];
            await pause(300);
            grid.data = [{ alphaField: 1, betaField: 2 }];
            return "done";`);
        const text = await ctx.waitFor((active) => screen(active),
            (value) => value.includes("alphaField") && value.includes("betaField"));
        ctx.expect(text).toContain("betaField");
    })),

    test("Log View lines: applies new grid columns", withManagedLog(async (ctx) => {
        await ctx.script(`${PAUSE}
            const grid = ui.show.grid([{ alphaField: 1, betaField: 2 }]);
            await pause(300);
            grid.columns = [{ key: "betaField", title: "Renamed" }];
            return "done";`);
        const text = await ctx.waitFor((active) => screen(active),
            (value) => value.includes("Renamed") && !value.includes("alphaField"));
        ctx.expect(text).toContain("Renamed");
    })),

    test("Log View lines: keeps the last change in a duplicate", withManagedLog(async (ctx) => {
        const previous = await pageIds(ctx);
        let copyId;
        try {
            const raw = await ctx.script(`${PAUSE}
                const progress = ui.show.progress("A");
                await pause(500);
                const known = new Set(app.pages.all.map((page) => page.id));
                progress.value = 5;
                document.querySelector('[data-name="page-tab"][data-page-id=${JSON.stringify(LOG_PAGE)}]')
                    .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
                const started = performance.now();
                let item;
                while (!(item = document.querySelector('${menuRow("page-tab-duplicate")}'))) {
                    if (performance.now() - started > 2000) throw new Error("no Duplicate menu item");
                    await pause(5);
                }
                item.click();
                const reached = performance.now() - started;
                let copy;
                while (!(copy = app.pages.all.find((page) => !known.has(page.id)))) await pause(20);
                await pause(600);
                return JSON.stringify({ id: copy.id, reached, content: copy.content });`);
            const copy = JSON.parse(raw);
            copyId = copy.id;
            ctx.expect(copy.reached < 250).toBe(true);
            ctx.expect(copy.content).toContain('"value":5');
        } finally {
            copyId ??= (await pageIds(ctx)).find((id) => !previous.includes(id) && id !== LOG_PAGE);
            if (copyId) await closePage(ctx, copyId);
        }
    })),
];
