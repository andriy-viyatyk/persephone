import { test } from "../../../lib/context.mjs";
import { closePublishedSample, openPublishedBoard, waitForDom } from "../helpers.mjs";

const requiresPublishedBoard = { requires: ["launch", "published-board-checkout"] };

const memberPath = (parentPath, name) => (/^[A-Za-z_$][\w$]*$/.test(name) ? `${parentPath}.${name}` : `${parentPath}[${JSON.stringify(name)}]`);
const named = (name) => `[data-name=${JSON.stringify(name)}]`;
const treeRow = (path) => `#tree ${named(path)}`;

/** What the page shows about the selected thing. */
const DETAILS = `() => ({
    path: document.querySelector('#path').textContent,
    tree: document.querySelector('#tree [aria-selected="true"]')?.dataset.name,
    value: document.querySelector('#valueText').textContent,
    caution: document.querySelector('#caution').textContent,
    hint: document.querySelector('#hint').hidden ? null : document.querySelector('#hintText').textContent,
    canRead: !document.querySelector('#read').hidden,
    hasInput: Boolean(document.querySelector('[data-name="input"]')),
})`;

async function withExplorer(ctx, run) {
    let handle;
    try {
        handle = await openPublishedBoard(ctx, "aivision-explorer");
        const { editor } = handle;
        await waitForDom(ctx, editor, `() => Boolean(document.querySelector('${treeRow("root")}'))`, Boolean);
        await run(editor, handle.id);
    } finally {
        await closePublishedSample(ctx, handle);
    }
}

/** Scrolls the tree from its beginning to its end, because only rows in view are in the page. Returns the paths of all rows. */
const allRows = (editor) =>
    editor.evaluate(`async () => {
        const view = document.querySelector('#tree .pk-render-viewport');
        const paths = new Set();
        for (let top = 0; ; top += 200) {
            view.scrollTop = top;
            await new Promise((done) => setTimeout(done, 30));
            for (const row of document.querySelectorAll('#tree [role="treeitem"]')) paths.add(row.dataset.name);
            if (top >= view.scrollHeight - view.clientHeight) return [...paths];
        }
    }`);

async function showRow(ctx, editor, path) {
    await waitForDom(
        ctx,
        editor,
        `async () => {
            const view = document.querySelector('#tree .pk-render-viewport');
            for (let top = 0; top <= view.scrollHeight; top += 200) {
                view.scrollTop = top;
                await new Promise((done) => setTimeout(done, 30));
                const row = [...document.querySelectorAll('#tree [role="treeitem"]')].find((one) => one.dataset.name === ${JSON.stringify(path)});
                if (!row) continue;
                row.scrollIntoView({ block: 'center' });
                await new Promise((done) => setTimeout(done, 60));
                return true;
            }
            return false;
        }`,
        Boolean,
    );
}

/** Selects a row, and opens it when it is a branch. Returns what the page shows then. */
async function select(ctx, editor, path, { open = false } = {}) {
    await showRow(ctx, editor, path);
    await editor.click(treeRow(path));
    if (open) await editor.click(`${treeRow(path)} .pk-list-arrow`);
    return waitForDom(ctx, editor, DETAILS, (details) => details?.path === path);
}

export default [
    test("opens the board and shows the live root", async (ctx) => {
        await withExplorer(ctx, async (editor) => {
            const root = await ctx.call("$describe");
            ctx.expect(root.kind).toBe("Persephone");
            const names = ["pages", "boards", "helpSearch", "events"];
            for (const name of names) ctx.expect(root.members.some((member) => member.name === name)).toBe(true);

            const paths = await allRows(editor);
            for (const name of ["root", "$help", ...names]) ctx.expect(paths.includes(name)).toBe(true);
            const details = await waitForDom(ctx, editor, DETAILS, (state) => state?.hint);
            ctx.expect(details.hint.startsWith("Persephone — ")).toBe(true);
            const views = await editor.evaluate("() => [...document.querySelectorAll('#navigatorViews label')].map((label) => label.dataset.name)");
            ctx.expect(views.join()).toBe("model,search,events");
        });
    }, requiresPublishedBoard),

    test("opens a node, reads a leaf and the help, which have no hint", async (ctx) => {
        await withExplorer(ctx, async (editor) => {
            const description = await ctx.call("pages.$describe");
            const node = await select(ctx, editor, "pages", { open: true });
            ctx.expect(node.path).toBe("pages");
            const expected = ["pages.$help", ...description.children.map((child) => child.path), ...description.members.map((member) => memberPath("pages", member.name))];
            await waitForDom(ctx, editor, `() => Boolean(document.querySelector('${treeRow("pages.$help")}'))`, Boolean);
            const paths = await allRows(editor);
            ctx.expect(expected.filter((path) => !paths.includes(path)).join()).toBe("");

            const version = await ctx.callText("version");
            await select(ctx, editor, "version");
            const leaf = await waitForDom(ctx, editor, DETAILS, (details) => details?.value === version);
            ctx.expect(leaf.hint).toBe(null);

            const text = await ctx.callText("$help");
            await select(ctx, editor, "$help");
            const help = await waitForDom(ctx, editor, DETAILS, (details) => details?.value === text);
            ctx.expect(help.hint).toBe(null);
        });
    }, requiresPublishedBoard),

    test("lists the members, and a click opens one with its value", async (ctx) => {
        await withExplorer(ctx, async (editor) => {
            const description = await ctx.call("$describe");
            await editor.click('#detailViews [data-name="members"]');
            const members = await waitForDom(
                ctx,
                editor,
                `() => ({
                    label: document.querySelector('#detailViews [data-name="members"]').textContent,
                    names: [...document.querySelectorAll('#memberList .av-member')].map((row) => row.dataset.name),
                })`,
                (state) => state?.names.length > 0,
            );
            ctx.expect(members.label).toContain(String(description.members.length));
            ctx.expect(members.names.length).toBe(description.members.length);

            await editor.type("#memberQuery", "version");
            await editor.click(`#memberList ${named("version")}`);
            const version = await ctx.callText("version");
            // The tree scrolls to its row, which is drawn a moment later.
            await waitForDom(ctx, editor, DETAILS, (details) => details?.path === "version" && details.value === version && details.tree === "version");

            await editor.click("#back");
            const isInMembers = await waitForDom(
                ctx,
                editor,
                "() => ({ path: document.querySelector('#path').textContent, isShown: !document.querySelector('#members').hidden })",
                (state) => state?.path !== "version",
            );
            ctx.expect(isInMembers.isShown).toBe(true);
        });
    }, requiresPublishedBoard),

    test("help search opens a method without invoking it", async (ctx) => {
        await withExplorer(ctx, async (editor) => {
            const hits = await ctx.call("helpSearch", ["empty text page", 20]);
            ctx.expect(hits.some((hit) => hit.path === "pages.addEmptyPage()")).toBe(true);
            const pagesBefore = await ctx.call("pages.all");
            await editor.click('#navigatorViews [data-name="search"]');
            await editor.type("#query", "empty text page");
            const hit = `#results ${named("pages.addEmptyPage()")}`;
            await waitForDom(ctx, editor, `() => Boolean(document.querySelector('${hit}'))`, Boolean);
            await editor.click(hit);
            const details = await waitForDom(ctx, editor, DETAILS, (state) => state?.path === "pages.addEmptyPage");
            ctx.expect(details.value).toBe("Not invoked yet.");
            ctx.expect(details.hasInput).toBe(true);
            const pagesAfter = await ctx.call("pages.all");
            ctx.expect(pagesAfter.length).toBe(pagesBefore.length);

            await editor.click('#navigatorViews [data-name="model"]');
            await waitForDom(ctx, editor, DETAILS, (state) => state?.tree === "pages.addEmptyPage");
        });
    }, requiresPublishedBoard),

    test("shows an event that comes while the events are open", async (ctx) => {
        await withExplorer(ctx, async (editor) => {
            await editor.click('#navigatorViews [data-name="events"]');
            await waitForDom(ctx, editor, "() => ({ isShown: document.querySelector('#events').getClientRects().length > 0 })", (state) => state?.isShown);
            const before = await ctx.call("events.recent", [50]);
            const beforeSeq = Math.max(0, ...before.map((event) => event.seq ?? 0));

            await editor.evaluate("() => { const remote = window.persephone.aiVision.expose({ aiVision: { kind: 'Us2108Probe', summary: 'Test probe that raises one notify event.', members: [] } }); remote.notify('US-2108 synthetic event'); return true; }");
            const isExpected = (event) => event.kind === "remote-notify" && event.seq > beforeSeq && event.text?.includes("US-2108 synthetic event");
            const recent = await ctx.waitFor(() => ctx.call("events.recent", [50]), (events) => events.some(isExpected));
            const { seq } = recent.find(isExpected);

            const row = `#events ${named(`event-${seq}`)}`;
            const line = await waitForDom(ctx, editor, `() => { const row = document.querySelector('${row}'); return row && { kind: row.querySelector('.pk-list-label').textContent, text: row.dataset.line }; }`, Boolean);
            ctx.expect(line.kind).toBe("remote-notify");
            ctx.expect(line.text).toContain("US-2108 synthetic event");
            await editor.click(row);
            const details = await waitForDom(ctx, editor, DETAILS, (state) => state?.path === "remote-notify");
            ctx.expect(JSON.parse(details.value).seq).toBe(seq);
        });
    }, requiresPublishedBoard),

    test("invokes harmless events.recent and shows the returned events", async (ctx) => {
        await withExplorer(ctx, async (editor) => {
            await select(ctx, editor, "events", { open: true });
            await waitForDom(ctx, editor, `() => Boolean(document.querySelector('${treeRow("events.recent")}'))`, Boolean);
            await select(ctx, editor, "events.recent");
            const input = '#operation [data-name="input"]';
            const inputError = "() => ({ text: document.querySelector('#inputError').textContent })";

            await editor.type(input, "5");
            await editor.click("#run");
            await waitForDom(ctx, editor, inputError, (error) => error?.text.length > 0);

            await editor.type(input, "[5]");
            await editor.click("#run");
            const returned = await waitForDom(ctx, editor, DETAILS, (details) => details?.value.startsWith("["));
            const displayed = JSON.parse(returned.value);
            ctx.expect(displayed.length <= 5).toBe(true);
            ctx.expect(displayed.every((event) => typeof event.seq === "number" && typeof event.kind === "string")).toBe(true);
            ctx.expect(displayed.every((event, index) => index === 0 || displayed[index - 1].seq >= event.seq)).toBe(true);
            const recent = await ctx.call("events.recent", [50]);
            ctx.expect(displayed.every((event) => recent.some(({ seq }) => seq === event.seq))).toBe(true);
        });
    }, requiresPublishedBoard),

    test("caution on grouped-page Read can be cancelled without creating a page", async (ctx) => {
        await withExplorer(ctx, async (editor, id) => {
            const pagesBefore = await ctx.call("pages.all");
            const description = await ctx.call("pages.$describe");
            const pagePath = description.children.find((child) => child.summary?.includes(`id=${id}`)).path;
            await select(ctx, editor, "pages", { open: true });
            await select(ctx, editor, pagePath, { open: true });
            const groupedPath = `${pagePath}.grouped`;
            const details = await select(ctx, editor, groupedPath);
            ctx.expect(details.caution).toContain("CREATES");
            ctx.expect(details.canRead).toBe(true);

            const dialog = "() => Boolean(document.querySelector('.pk-dialog'))";
            await editor.click("#read");
            await waitForDom(ctx, editor, dialog, Boolean);
            await editor.pressKey("Escape");
            await waitForDom(ctx, editor, dialog, (isOpen) => isOpen === false);
            const after = await waitForDom(ctx, editor, DETAILS, Boolean);
            ctx.expect(after.value).toBe(details.value);
            const pagesAfter = await ctx.call("pages.all");
            ctx.expect(pagesAfter.length).toBe(pagesBefore.length);
        });
    }, requiresPublishedBoard),
];
