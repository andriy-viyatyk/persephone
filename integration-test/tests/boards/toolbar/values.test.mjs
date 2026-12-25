import { test } from "../../../lib/context.mjs";
import {
    closeBoardPage, fixtureBoard, openBoardPage, replaceText, trustFixtureBoard, untrustBoard,
} from "../../helpers/boards.mjs";

const BOARD = "toolbar-values/board";

const control = (id) => `[data-name="board-toolbar-control-${id}"]`;
const inputOf = (id) => `${control(id)} input`;

const host = (ctx, expression) => ctx.app.window.screen.evaluate(expression);
const click = (ctx, selector) => ctx.app.window.screen.click(selector);

const textOf = (ctx, selector) => host(ctx, `() => document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`);
const valueOf = (ctx, id) => host(ctx, `() => document.querySelector(${JSON.stringify(inputOf(id))})?.value ?? null`);

/** The segment button of `scope` with this label. */
const segment = (label) => `Array.from(document.querySelectorAll('${control("scope")} button[role="radio"]'))
    .find((button) => button.textContent.trim() === "${label}")`;

/** What the toolbar shows for every control that holds a user value. */
const shownValues = (ctx) => host(ctx, `() => {
    const find = (selector) => document.querySelector(selector);
    return {
        toggle: find('${control("enabled")}')?.dataset.checked ?? find('${control("enabled")} [data-checked]')?.dataset.checked,
        segment: ${segment("Everything")}?.getAttribute("aria-checked"),
        select: find('${inputOf("view")}')?.value,
        breadcrumb: Array.from(document.querySelectorAll('${control("path")} span[data-part="segment"]'), (part) => part.textContent).sort(),
        query: find('${inputOf("query")}')?.value,
    };
}`);

const events = (editor) => editor.evaluate("() => window.events");
const ticks = (editor) => editor.evaluate("() => window.ticks");

async function waitForTicks(ctx, editor, more) {
    const from = await ticks(editor);
    await ctx.waitFor(() => ticks(editor), (value) => value >= from + more);
}

async function waitForEvent(ctx, editor, id, value) {
    await ctx.waitFor(() => events(editor), (list) => list.some((event) => event.id === id && event.value === value));
}

async function withBoard(ctx, run) {
    const root = fixtureBoard(ctx, BOARD);
    let page;
    try {
        await trustFixtureBoard(ctx, root);
        page = await openBoardPage(ctx, root);
        await ctx.app.window.screen.waitFor({ selector: inputOf("query") });
        await run(page.editor);
    } finally {
        await closeBoardPage(ctx, page?.id);
        await untrustBoard(ctx, root);
    }
}

/** Changes the toggle, the segmented control, the select and the breadcrumb as a user does. */
async function chooseValues(ctx, editor) {
    await click(ctx, `${control("enabled")}`);
    await waitForEvent(ctx, editor, "enabled", true);
    await host(ctx, `() => ${segment("Everything")}.setAttribute("data-test-segment", "everything")`);
    await click(ctx, '[data-test-segment="everything"]');
    await waitForEvent(ctx, editor, "scope", "all");
    await click(ctx, inputOf("view"));
    await ctx.waitFor(() => host(ctx, `() => {
        const option = Array.from(document.querySelectorAll('[role="option"]'))
            .find((element) => element.textContent.trim() === "Open");
        option?.setAttribute("data-test-option", "open");
        return !!option;
    }`), (found) => found === true);
    await click(ctx, '[data-test-option="open"]');
    await waitForEvent(ctx, editor, "view", "open");
    await click(ctx, `${control("path")} span[data-part="segment"][data-index="0"]`);
    await waitForEvent(ctx, editor, "path", "a");
}

export default [
    test("toolbar: values survive an update of another control", async (ctx) => {
        await withBoard(ctx, async (editor) => {
            await chooseValues(ctx, editor);
            await replaceText(ctx, inputOf("query"), "filter");
            await waitForEvent(ctx, editor, "query", "filter");
            const chosen = { toggle: "true", segment: "true", select: "Open", breadcrumb: ["a"], query: "filter" };
            ctx.expect(await shownValues(ctx)).toEqual(chosen);

            await editor.evaluate('() => window.patch([{ id: "refresh", label: "Again" }])');
            await ctx.waitFor(() => textOf(ctx, control("refresh")), (text) => text === "Again");
            ctx.expect(await shownValues(ctx)).toEqual(chosen);
        });
    }),

    test("toolbar: a waiting input message arrives while other controls update", async (ctx) => {
        await withBoard(ctx, async (editor) => {
            await editor.evaluate("() => window.pulse()");
            await waitForTicks(ctx, editor, 2);
            await replaceText(ctx, inputOf("query"), "filter");
            // The assertion below reports what arrived when the message never comes.
            await ctx.waitFor(() => events(editor), (list) => list.length > 0, { timeout: 5000 }).catch(() => {});
            await editor.evaluate("() => window.stop()");
            ctx.expect(await events(editor)).toEqual([{ id: "query", type: "input", value: "filter" }]);
            ctx.expect(await valueOf(ctx, "query")).toBe("filter");
        });
    }),

    test("toolbar: typing keeps focus and caret while the board updates", async (ctx) => {
        await withBoard(ctx, async (editor) => {
            await replaceText(ctx, inputOf("query"), "abcdef");
            await host(ctx, `() => {
                const input = document.querySelector(${JSON.stringify(inputOf("query"))});
                input.focus();
                input.setSelectionRange(3, 3);
            }`);
            await editor.evaluate("() => window.pulse()");
            await waitForTicks(ctx, editor, 3);
            await ctx.waitFor(() => textOf(ctx, control("refresh")), (text) => /^Refresh \d+$/.test(text ?? ""));
            await editor.evaluate("() => window.stop()");
            ctx.expect(await host(ctx, `() => {
                const input = document.querySelector(${JSON.stringify(inputOf("query"))});
                return { focused: document.activeElement === input, start: input.selectionStart,
                    end: input.selectionEnd, value: input.value };
            }`)).toEqual({ focused: true, start: 3, end: 3, value: "abcdef" });
        });
    }),

    test("toolbar: a patch that names value drops the waiting message", async (ctx) => {
        await withBoard(ctx, async (editor) => {
            await editor.evaluate('() => window.repeat([{ id: "query", value: "same" }])');
            await ctx.waitFor(() => valueOf(ctx, "query"), (value) => value === "same");
            await replaceText(ctx, inputOf("query"), "same");
            // At least one patch follows the typing.
            await waitForTicks(ctx, editor, 3);
            await editor.evaluate("() => window.stop()");
            // Typed later, so its message comes after the time the first one would have been sent.
            await replaceText(ctx, inputOf("other"), "end");
            await waitForEvent(ctx, editor, "other", "end");
            ctx.expect((await events(editor)).filter((event) => event.id === "query")).toEqual([]);
        });
    }),

    test("US-2622 toolbar: a disabled select option cannot be chosen", async (ctx) => {
        await withBoard(ctx, async (editor) => {
            const press = (key) => ctx.call("window.screen.pressKey", [key]);
            const option = (label) => host(ctx, `() => {
                const found = Array.from(document.querySelectorAll('[role="option"]'))
                    .find((element) => element.checkVisibility({ checkVisibilityCSS: true }) && element.textContent.trim() === "${label}");
                found?.setAttribute("data-test-option", "${label}");
                return found ? { active: found.hasAttribute("data-active"), disabled: found.hasAttribute("data-disabled")
                    || found.getAttribute("aria-disabled") === "true" } : null;
            }`);
            const open = () => host(ctx, `() => document.querySelector('${control("view")}')?.querySelector('[data-type="select"]')?.dataset.state
                ?? document.querySelector('${control("view")}')?.dataset.state`);
            const waitForActive = (label) => ctx.waitFor(() => option(label), (row) => row?.active === true,
                { timeout: 5000, message: `${label} is not highlighted` });

            await click(ctx, inputOf("view"));
            await ctx.waitFor(() => option("Gone"), Boolean);
            await waitForActive("All");
            // A pointer refuses a disabled row, so the event is sent to it.
            await host(ctx, `() => document.querySelector('[data-test-option="Gone"]').dispatchEvent(new MouseEvent("mouseenter"))`);
            ctx.expect((await option("Gone")).active).toBe(false);
            ctx.expect((await option("Gone")).disabled).toBe(true);
            await ctx.call("window.screen.click", ['[data-test-option="Gone"]', { force: true }]);
            ctx.expect(await open()).toBe("open");
            await press("ArrowUp");
            await waitForActive("All");
            await press("Home");
            await waitForActive("All");
            await press("o");
            await waitForActive("Open");
            await press("ArrowUp");
            await waitForActive("Open");
            ctx.expect(await events(editor)).toEqual([]);
            await press("Enter");
            await waitForEvent(ctx, editor, "view", "open");
        });
    }),

    test("toolbar: set() shows the declared values again", async (ctx) => {
        await withBoard(ctx, async (editor) => {
            await chooseValues(ctx, editor);
            await replaceText(ctx, inputOf("query"), "filter");
            await waitForEvent(ctx, editor, "query", "filter");
            await editor.evaluate("() => window.declare()");
            await ctx.waitFor(() => valueOf(ctx, "query"), (value) => value === "");
            ctx.expect(await shownValues(ctx)).toEqual(
                { toggle: "false", segment: "false", select: "All", breadcrumb: ["a", "b"], query: "" });
        });
    }),
];
