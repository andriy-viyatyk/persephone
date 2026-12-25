import { registerPublishedBoard } from "../helpers/published-boards.mjs";
import { openBoardPage } from "../helpers/boards.mjs";
import { samePath } from "../helpers/path-comparison.mjs";

export function samePublishedRoot(left, right) {
    return samePath(left, right);
}

export async function openPublishedSample(ctx, boardId, sampleRel) {
    const root = await registerPublishedBoard(ctx, boardId);
    let id;

    try {
        const file = ctx.fixture(`boards-samples/${sampleRel}`);
        const page = await ctx.app.pages.openFile(file);
        id = page.id;

        const editorNode = ctx.app.pages[id].editor;
        const editorId = await editorNode.id;
        if (typeof editorId !== "string" || !editorId.startsWith("board-editor:")) {
            throw new Error(`Expected a published board editor, received ${editorId}.`);
        }
        if (!samePublishedRoot(editorId.slice("board-editor:".length), root)) {
            throw new Error("The opened board editor does not match the registered published board.");
        }
        if (!samePublishedRoot(await editorNode.boardRoot, root)) {
            throw new Error("The opened board page root does not match the registered published board.");
        }

        const editor = ctx.handle(editorNode);
        await ctx.app.pages.showPage(id);
        await ctx.waitFor("pages.activePage.id", (value) => value === id);
        await ctx.waitFor(`pages[${JSON.stringify(id)}].editor.frameReady`, (value) => value === true);

        return { id, editor, root, file };
    } catch (error) {
        await closePublishedSample(ctx, { id, root });
        throw error;
    }
}

export async function openPublishedBoard(ctx, boardId) {
    const root = await registerPublishedBoard(ctx, boardId);
    try {
        const { id, editor } = await openBoardPage(ctx, root);
        return { id, editor, root };
    } catch (error) {
        await closePublishedSample(ctx, { id: undefined, root });
        throw error;
    }
}

export async function closePublishedSample(ctx, handle) {
    if (handle?.id) {
        try { await ctx.app.pages.closePage(handle.id); } catch { /* cleanup must not hide the test failure */ }
    }
    if (handle?.root) {
        try { await ctx.app.boards.unregisterBoard(handle.root); } catch { /* already unregistered or cleanup is partial */ }
    }
}

export { selectBoardSettings } from "../helpers/boards.mjs";

export async function waitForDom(ctx, editor, expression, predicate) {
    return ctx.waitFor(async () => {
        try {
            return await editor.evaluate(expression);
        } catch {
            return null;
        }
    }, predicate);
}

export async function waitForModel(ctx, id, member, predicate) {
    return ctx.waitFor(
        async (active) => {
            try {
                return await active.app.pages[id].editor.app[member];
            } catch {
                return null;
            }
        },
        predicate,
    );
}

export async function closeNewSettingsPages(ctx, before) {
    try {
        const after = await ctx.app.pages.all;
        for (const page of after) {
            if (page.editor === "settings-view" && !before.some((old) => old.id === page.id)) {
                await ctx.app.pages.closePage(page.id);
            }
        }
    } catch { /* Cleanup must not hide the test result. */ }
}

export async function readChannel(ctx, editor, open) {
    return editor.evaluate(`async () => {
        const channel = await window.persephone.service.openChannel(${JSON.stringify(open)});
        return await new Promise(resolve => {
            let message = null;
            channel.onMessage(value => { message = value; });
            channel.onClose(reason => resolve({ message, closed: true, closeCode: reason?.code ?? null }));
        });
    }`);
}
