// US-2660: an option name a member does not know adds the envelope's `warning`; the result is unchanged.
import { test } from "../../../lib/context.mjs";
import { closeBrowserPage, closePage, fixturePage, openBrowserPage } from "../../browser/helpers.mjs";

const CALL = { timeout: 60000 };

/** The blocks of the reply as the agent gets it: the runner's decoder does not show the warning. */
const raw = async (ctx, path, args) => {
    const reply = await ctx._getClient().rawCall(path, args, { ...CALL, maxLength: 20000 });
    const roles = reply._meta?.["persephone/blocks"] ?? [];
    const block = (role) => reply.content[roles.indexOf(role)]?.text;
    return {
        isError: reply.isError === true,
        pending: reply._meta?.["persephone/pending"],
        body: block("body"),
        error: block("error"),
        warning: block("warning"),
    };
};

const member = (page, name) => `pages[${JSON.stringify(page.id)}].editor.${name}`;

async function withPage(ctx, file, run) {
    const page = await openBrowserPage(ctx, fixturePage(ctx, "automation", file));
    try {
        await run(page.editor, page);
    } finally {
        await closeBrowserPage(ctx, page);
    }
}

const clickEvents = (editor) => editor.evaluate('() => window.events.filter((e) => e.type === "click").length');

export default [
    test("unknown options: a misspelled click option is named with a suggestion", (ctx) => withPage(ctx, "actions-click.html", async (editor, page) => {
        await editor.waitFor({ selector: "#pad" });
        const reply = await raw(ctx, member(page, "click"), ["#pad", { tiemout: 5 }]);
        ctx.expect(reply.isError).toBe(false);
        ctx.expect(reply.warning).toBe('Warning: Unknown option "tiemout" for click. Did you mean "timeout"?');
        ctx.expect(await clickEvents(editor)).toBe(1);
    })),

    test("unknown options: a name with no near name lists the options", async (ctx) => {
        const reply = await raw(ctx, "window.screen.snapshot", [{ bogusOption: 1234567 }]);
        ctx.expect(reply.isError).toBe(false);
        ctx.expect(reply.warning).toContain('Unknown option "bogusOption" for snapshot. Its options: ');
        ctx.expect(reply.warning).toContain("tabId");
        ctx.expect(reply.warning).toContain("interactive");
        ctx.expect(reply.warning.includes("1234567")).toBe(false);
    }),

    test("unknown options: inline literals and aliases are checked", (ctx) => withPage(ctx, "actions-click.html", async (editor, page) => {
        await editor.waitFor({ selector: "#pad" });
        const inline = await raw(ctx, member(page, 'snapshot({"interactve":true})'));
        ctx.expect(inline.warning).toBe('Warning: Unknown option "interactve" for snapshot. Did you mean "interactive"?');
        const alias = await raw(ctx, member(page, "goto"), [fixturePage(ctx, "automation", "actions-click.html"), { waitUtnil: "load" }]);
        ctx.expect(alias.isError).toBe(false);
        ctx.expect(alias.warning).toBe('Warning: Unknown option "waitUtnil" for goto. Did you mean "waitUntil"?');
    })),

    test("unknown options: a failing call keeps its error and gains the warning", (ctx) => withPage(ctx, "actions-click.html", async (editor, page) => {
        await editor.waitFor({ selector: "#pad" });
        const reply = await raw(ctx, member(page, "waitFor"), [{ selector: "#nothing", timeot: 1, timeout: 300 }]);
        ctx.expect(reply.isError).toBe(true);
        ctx.expect(reply.error).toContain("#nothing");
        ctx.expect(reply.warning).toBe('Warning: Unknown option "timeot" for waitFor. Did you mean "timeout"?');
    })),

    test("unknown options: fillForm names a wrong field key and field option", (ctx) => withPage(ctx, "editable.html", async (editor, page) => {
        await editor.waitFor({ selector: "#rerender" });
        const reply = await raw(ctx, member(page, "fillForm"), [[
            { name: "Rerender", locator: "#rerender", action: "type", value: "filled", vale: 1, options: { slowyl: true } },
        ]]);
        ctx.expect(reply.isError).toBe(false);
        ctx.expect(reply.warning).toContain('Unknown option "vale" for fillForm field 1. Did you mean "value"?');
        ctx.expect(reply.warning).toContain('Unknown option "slowyl" for fillForm field 1. Did you mean "slowly"?');
        ctx.expect(await editor.getValue("#rerender")).toBe("filled");
    })),

    test("unknown options: a pending call and its kept result keep the warning", async (ctx) => {
        const expected = 'Warning: Unknown option "titel" for confirm. Did you mean "title"?';
        const dialog = { dialog: true };
        try {
            const blocked = await raw(ctx, "ui.confirm", ["US-2660", { titel: "x" }]);
            const runId = blocked.pending?.runId;
            ctx.expect(Boolean(runId)).toBe(true);
            ctx.expect(blocked.warning).toBe(expected);
            await ctx.waitFor("dialogs[0].message", (value) => value === "US-2660", dialog);
            await ctx.call("dialogs[0].click", ["Yes"], dialog);
            const done = await raw(ctx, "script.result", [runId]);
            ctx.expect(done.body).toBe("Yes");
            ctx.expect(done.warning).toBe(expected);
        } finally {
            await ctx.call("dialogs[0].cancel", [], dialog).catch(() => {});
        }
    }),

    test("unknown options: a misspelled storage option warns and the value is still set", (ctx) => withPage(ctx, "actions-click.html", async (editor, page) => {
        await editor.waitFor({ selector: "#pad" });
        try {
            const reply = await raw(ctx, member(page, "storage.set"), ["us-2660", "kept", { are: "local" }]);
            ctx.expect(reply.isError).toBe(false);
            ctx.expect(reply.warning).toBe('Warning: Unknown option "are" for set. Did you mean "area"?');
            ctx.expect(await editor.evaluate('() => localStorage.getItem("us-2660")')).toBe("kept");
        } finally {
            await editor.evaluate('() => localStorage.removeItem("us-2660")').catch(() => {});
        }
    })),

    test("unknown options: correct calls and free-form objects get no warning", (ctx) => withPage(ctx, "actions-click.html", async (editor, page) => {
        await editor.waitFor({ selector: "#pad" });
        const calls = [
            [member(page, "click"), ["#pad", { timeout: 2000 }]],
            [member(page, "click"), [{ role: "button", name: "Pad" }]],
            [member(page, "evaluate"), ["(a) => a.tiemout", { args: [{ tiemout: 1 }] }]],
        ];
        for (const [path, args] of calls) {
            const reply = await raw(ctx, path, args);
            ctx.expect(reply.isError).toBe(false);
            ctx.expect(reply.warning).toBe(undefined);
        }
        // A path that is refused calls nothing, so nothing is said about its arguments.
        const refused = await raw(ctx, 'pages["us-2660-none"].editor.click', ["#pad", { tiemout: 5 }]);
        ctx.expect(refused.isError).toBe(true);
        ctx.expect(refused.warning).toBe(undefined);
        let logPageId;
        try {
            logPageId = (await ctx.app.pages.addEditorPage("log-view", "jsonl", "us-2660.log.jsonl", "")).id;
            const push = await raw(ctx, `pages[${JSON.stringify(logPageId)}].editor.push`, [{ type: "output.text", text: "x" }]);
            ctx.expect(push.isError).toBe(false);
            ctx.expect(push.warning).toBe(undefined);
        } finally {
            if (logPageId) await closePage(ctx, logPageId);
        }
    })),

    test("unknown options: a script that passes an unknown option gets no warning", (ctx) => withPage(ctx, "actions-click.html", async (editor, page) => {
        await editor.waitFor({ selector: "#pad" });
        const reply = await raw(ctx, "script.execute", ['return await page.editor.count("button", { nht: 1 });', page.id, "javascript"]);
        ctx.expect(reply.isError).toBe(false);
        ctx.expect(JSON.parse(reply.body).text).toBe("1");
        ctx.expect(reply.warning).toBe(undefined);
    })),
];
