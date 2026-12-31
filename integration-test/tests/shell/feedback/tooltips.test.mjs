import { test } from "../../../lib/context.mjs";
import { TOOLTIP } from "../../helpers/ui-parts.mjs";

export default [
    test("a control removed while hovered shows no tooltip", async (ctx) => {
        const screen = ctx.app.window.screen;
        const button = '[data-name="page-tabs-add"] [data-name="split-primary"]';
        try {
            await screen.hover(button);
            // The whole split button: removing the primary alone slides the caret under the
            // pointer, and the caret's own tooltip would be read instead.
            await screen.evaluate(`() => {
                const element = document.querySelector('[data-name="page-tabs-add"]');
                window.__us2493 = { element, parent: element.parentNode, next: element.nextSibling };
                element.remove();
            }`);
            // Longer than the 800 ms show delay: this checks that nothing happens.
            const shown = await ctx.script(
                'await new Promise((resolve) => setTimeout(resolve, 1500)); '
                + `return String(Boolean(document.querySelector(${JSON.stringify(TOOLTIP)})));`);
            ctx.expect(shown).toBe("false");
        } finally {
            await screen.evaluate(`() => {
                const saved = window.__us2493;
                if (saved) saved.parent.insertBefore(saved.element, saved.next);
                delete window.__us2493;
            }`);
        }
    }),
];
