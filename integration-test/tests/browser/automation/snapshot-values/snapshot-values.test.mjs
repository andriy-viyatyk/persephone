import { createServer } from "node:http";
import { test } from "../../../../lib/context.mjs";
import { closeBrowserPage, openBrowserPage } from "../../helpers.mjs";

const VALUES = ["alpha-text-value", "beta-area-value", "gamma-editable-generic", "delta-editable-role",
    "31415", "epsilon-wrapped-value", "zeta-heading-editable", "27182"];
const PASSWORDS = ["pw-secret-one", "pw-secret-two"];

const FIXTURE = `<!doctype html><title>values</title><body>
<label>Text field <input value="alpha-text-value"></label>
<label>Area field <textarea>beta-area-value</textarea></label>
<div contenteditable>gamma-editable-generic</div>
<div contenteditable role="textbox" aria-label="Rich field">delta-editable-role</div>
<label>Choice field <select><option selected>Blue option</option><option>Red option</option></select></label>
<label>Number field <input type="number" value="27182"></label>
<label><input type="checkbox"> after <input type="text" value="31415" aria-label="Day count"> days</label>
<div style="cursor:pointer"><textarea aria-label="Wrapped field">epsilon-wrapped-value</textarea></div>
<h2>Note <span contenteditable>zeta-heading-editable</span></h2>
<label>Secret field <input type="password" value="pw-secret-one"></label>
<label>Shown field <input id="shown" type="password" autocomplete="current-password" value="pw-secret-two"></label>`;

async function withPage(ctx, run) {
    const server = createServer((_request, response) => {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(FIXTURE);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    let page;
    try {
        page = await openBrowserPage(ctx, `http://127.0.0.1:${server.address().port}/`);
        await run(page.editor);
    } finally {
        await closeBrowserPage(ctx, page);
        server.closeAllConnections();
        server.close();
    }
}

const found = (snapshot, texts) => texts.filter((text) => snapshot.includes(text));

export default [
    test("values are shown by default and passwords are masked", async (ctx) => {
        await withPage(ctx, async (editor) => {
            const snapshot = await editor.snapshot();
            ctx.expect(found(snapshot, VALUES)).toEqual(VALUES);
            ctx.expect(found(snapshot, PASSWORDS)).toEqual([]);
            await editor.evaluate("(document.querySelector('#shown').type = 'text', true)");
            const shown = await editor.snapshot();
            ctx.expect(found(shown, PASSWORDS)).toEqual([]);
            ctx.expect(/textbox "Shown field ?"/.test(shown)).toBe(true);
        });
    }),

    test("values: false leaves values out and keeps fields, labels and options", async (ctx) => {
        await withPage(ctx, async (editor) => {
            for (const interactive of [false, true]) {
                const snapshot = await editor.snapshot({ values: false, interactive });
                ctx.expect(found(snapshot, [...VALUES, ...PASSWORDS])).toEqual([]);
                for (const name of ["Text field", "Area field", "Rich field", "Number field", "Day count", "Wrapped field", "Secret field"]) {
                    // A label's text keeps its trailing space in the name.
                    ctx.expect([name, new RegExp(`"${name} ?" `).test(snapshot)]).toEqual([name, true]);
                }
                ctx.expect(snapshot).toContain('option "Blue option"');
                ctx.expect(snapshot).toContain('option "Red option"');
                ctx.expect(/textbox "Text field ?"[^\n]*\[ref=e\d+\]$/m.test(snapshot)).toBe(true);
            }
        });
    }),

    test("values must be a boolean", async (ctx) => {
        await withPage(ctx, async (editor) => {
            let message = "no error";
            try { await editor.snapshot({ values: "false" }); }
            catch (error) { message = error.message; }
            ctx.expect(message).toContain("snapshot values must be true or false.");
        });
    }),
];
