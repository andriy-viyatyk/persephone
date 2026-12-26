import { test } from "../../../../lib/context.mjs";
import { mainProcessId, pressOk } from "../../../helpers/native-box.mjs";
import { startCall } from "../../../helpers/pending-call.mjs";
import { closeBrowserPage, fixturePage, openBrowserPage } from "../../helpers.mjs";

export const alone = "native-dialog";

const ARM_DELAY_MS = 3500; // longer than the 2 s automation window of the arming call
const BOX_TIMEOUT_MS = 10000;
const DIALOG = { dialog: true };

const boxOpen = (ctx) => ctx.call("windows[0].nativeDialog.open", undefined, DIALOG);
const waitForBox = (ctx, open) => ctx.waitFor("windows[0].nativeDialog.open", (value) => value === open,
    { dialog: true, timeout: BOX_TIMEOUT_MS });
const dismissBox = (ctx) => ctx.call("windows[0].nativeDialog.dismiss", [], DIALOG);

/** The page's dialog records. `dialogs()` is passive: it neither answers a dialog nor renews the automation window. */
async function records(ctx, page) {
    return (await ctx.app.withOptions(DIALOG).pages[page.id].editor.dialogs()).dialogs;
}

const waitForRecords = (ctx, page, predicate) => ctx.waitFor(() => records(ctx, page), predicate, { timeout: BOX_TIMEOUT_MS });
const resultText = (page) => page.editor.evaluate("document.querySelector('#result').textContent");

async function withFixturePage(ctx, run) {
    const page = await openBrowserPage(ctx, fixturePage(ctx, "automation", "dialogs-user.html"));
    try {
        await run(page);
    } finally {
        try {
            for (let attempt = 0; attempt < 3 && await boxOpen(ctx); attempt += 1) await dismissBox(ctx);
            await ctx.app.withOptions(DIALOG).pages[page.id].editor.dialogs({ policy: "dismiss" });
        } catch { /* cleanup must not hide the test's own error */ }
        await closeBrowserPage(ctx, page);
    }
}

const options = { requires: ["windows", "launch"] };

export default [
    test("a confirm the user accepts does not block the next automation call", async (ctx) => {
        const processId = await mainProcessId(ctx);
        await withFixturePage(ctx, async (page) => {
            await page.editor.evaluate(`armConfirm(${ARM_DELAY_MS})`);
            await waitForBox(ctx, true);
            await pressOk(new URL(fixturePage(ctx, "automation", "dialogs-user.html")).origin, processId);
            await waitForBox(ctx, false);
            ctx.expect(await resultText(page)).toBe("true");
            ctx.expect((await records(ctx, page)).at(-1).disposition).toBe("accepted");
        });
    }, options),

    test("a confirm the user dismisses under the manual policy does not block the tab", async (ctx) => {
        await withFixturePage(ctx, async (page) => {
            await page.editor.dialogs({ policy: "manual" });
            await page.editor.evaluate(`armConfirm(${ARM_DELAY_MS})`);
            await waitForBox(ctx, true);
            await dismissBox(ctx);
            await waitForBox(ctx, false);
            ctx.expect(await resultText(page)).toBe("false");
            ctx.expect((await records(ctx, page)).at(-1).disposition).toBe("dismissed");
            ctx.expect(await page.editor.snapshot()).toContain("was dismissed");
            await ctx.expect.rejects(() => page.editor.handleDialog(true), { message: "No pending JavaScript dialog" });
        });
    }, options),

    test("automation answers dialogs under accept, dismiss and manual and the next call works", async (ctx) => {
        await withFixturePage(ctx, async (page) => {
            for (const [policy, result] of [["accept", "true"], ["dismiss", "false"]]) {
                await page.editor.dialogs({ policy });
                await page.editor.click("#confirm");
                ctx.expect(await resultText(page)).toBe(result);
            }
            await page.editor.dialogs({ policy: "manual" });
            // The click answers "pending" while the dialog waits (US-2659).
            const click = startCall(ctx, `pages[${JSON.stringify(page.id)}].editor.click`, ["#confirm"]);
            await waitForRecords(ctx, page, (value) => value.at(-1)?.disposition === "pending");
            await page.editor.handleDialog(true);
            await click();
            ctx.expect(await resultText(page)).toBe("true");
            ctx.expect((await records(ctx, page)).at(-1).disposition).toBe("accepted");
        });
    }, options),

    test("a second dialog the guard answers itself does not stay pending", async (ctx) => {
        await withFixturePage(ctx, async (page) => {
            await page.editor.evaluate(`armTwo(${ARM_DELAY_MS})`);
            await waitForBox(ctx, true);
            const open = await waitForRecords(ctx, page, (value) => value.length === 2 && value[1].disposition !== "pending");
            ctx.expect(open.map((record) => record.disposition)).toEqual(["pending", "dismissed"]);
            for (let attempt = 0; attempt < 3 && await boxOpen(ctx); attempt += 1) await dismissBox(ctx);
            await waitForBox(ctx, false);
            ctx.expect(await page.editor.evaluate("1 + 1")).toBe(2);
            ctx.expect((await records(ctx, page)).map((record) => record.disposition)).toEqual(["dismissed", "dismissed"]);
        });
    }, options),

    // A reload does not cancel the box of a waiting page; a commit in another process (cross-site) does.
    test("going back to another site while the box is open closes the record", async (ctx) => {
        await withFixturePage(ctx, async (page) => {
            const url = fixturePage(ctx, "automation", "dialogs-user.html");
            for (const target of [url.replace("//127.0.0.1", "//localhost"), url]) {
                await page.editor.navigate(target);
                await ctx.waitFor(() => page.editor.evaluate("`${location.origin} ${typeof armConfirm}`"),
                    (value) => value === `${new URL(target).origin} function`, { timeout: BOX_TIMEOUT_MS });
            }
            await page.editor.evaluate(`armConfirm(${ARM_DELAY_MS})`);
            await waitForBox(ctx, true);
            await ctx.call("window.screen.click", ['[data-name="toolbar-back"]'], DIALOG);
            await waitForBox(ctx, false);
            await waitForRecords(ctx, page, (value) => value.at(-1)?.disposition === "dismissed");
            ctx.expect(await resultText(page)).toBe("");
        });
    }, options),
];
