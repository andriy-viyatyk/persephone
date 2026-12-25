import { lstatSync, realpathSync, symlinkSync, unlinkSync } from "node:fs";
import path from "node:path";
import { answerDialog } from "./catalog-items.mjs";

/** Junctions for tests of items behind links, and the hub actions on such items. */

const inside = (parent, child) => {
    const relative = path.relative(parent, child);
    return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
};

/** Throws unless `link` is a junction whose target is a folder inside the fixture work folder. */
export function assertFixtureJunction(ctx, link) {
    const work = realpathSync(ctx.fixture("."));
    if (!lstatSync(link).isSymbolicLink()) throw new Error(`Not a junction: ${link}`);
    const target = realpathSync(link);
    if (!inside(work, target)) throw new Error(`Junction target is outside the fixture folder: ${link} -> ${target}`);
}

/** A junction at `link` (inside the test profile) to `target`, a throwaway folder inside `ctx.fixture`. */
export function makeJunction(ctx, target, link) {
    const work = realpathSync(ctx.fixture("."));
    const real = realpathSync(target);
    if (!inside(work, real)) throw new Error(`Junction target is outside the fixture folder: ${real}`);
    if (!inside(path.dirname(ctx.fixture(".")), path.resolve(link))) throw new Error(`Junction is outside the test profile: ${link}`);
    symlinkSync(real, link, "junction");
    assertFixtureJunction(ctx, link);
    return link;
}

/** Remove the junction itself, never what it points to. Call before any recursive delete. */
export function removeJunction(link) {
    try { if (lstatSync(link).isSymbolicLink()) unlinkSync(link); }
    catch (error) { if (error?.code !== "ENOENT") throw error; }
}

const evaluate = (ctx, script) => ctx.call("window.screen.evaluate", [script], { dialog: true });
const newToasts = (ctx) => evaluate(ctx, `() => Array.from(document.querySelectorAll('[data-type="notification"]:not([data-test-seen])')).map((toast) => toast.textContent).join("\\n")`);

/** Click a hub button and answer its question, when one comes before an error toast. */
export async function hubAction(ctx, selector, title, answer) {
    await ctx.waitFor((active) => evaluate(active, `() => Boolean(document.querySelector('${selector}'))`), Boolean,
        { dialog: true, message: `the hub offers ${selector}` });
    // An error toast stays until it is clicked and would cover the button.
    await evaluate(ctx, `() => document.querySelectorAll('[data-type="notification"]').forEach((toast) => { toast.setAttribute("data-test-seen", ""); toast.click(); })`);
    await ctx.call("window.screen.click", [selector], { dialog: true });
    const first = await ctx.waitFor(async (active) => ({
        title: await active.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => ""),
        toast: (await newToasts(active)).trim(),
    }), (value) => value.title === title || value.toast !== "", { dialog: true, timeout: 60000, message: `${selector} asks or reports` });
    if (first.title === title) await answerDialog(ctx, title, answer);
}

/** Wait until the action either reached `done` or reported something in a toast. */
export async function hubOutcome(ctx, done = async () => false) {
    return ctx.waitFor(async (active) => ({ done: Boolean(await done()), toast: (await newToasts(active)).trim() }),
        (value) => value.done || value.toast !== "", { dialog: true, timeout: 60000, message: "the action finishes or reports" });
}
