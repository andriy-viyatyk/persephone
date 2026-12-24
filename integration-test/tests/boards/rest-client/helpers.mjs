import { closeBoardPage } from "../../helpers/boards.mjs";

export function request(id, name, collection, method, url, options = {}) {
    return {
        id,
        name,
        collection,
        method,
        url,
        headers: options.headers ?? [],
        body: options.body ?? "",
        bodyType: options.bodyType ?? "none",
        bodyLanguage: options.bodyLanguage ?? "plaintext",
        formData: [],
        binaryFilePath: "",
        formDataEntries: [],
    };
}

export function collectionText(requests) {
    return `${JSON.stringify({ type: "rest-client", requests }, null, 2)}\n`;
}

export async function openRestClient(ctx, path) {
    const opened = await ctx.app.pages.openFile(ctx.fixture(path));
    if (!opened?.id) throw new Error(`Could not open REST Client fixture: ${path}`);
    return opened.id;
}

export async function waitForRestClient(ctx, pageId) {
    await ctx.waitFor(`pages[${JSON.stringify(pageId)}].editor.frameReady`, (value) => value === true, { timeout: 15000 });
    const model = await ctx.waitFor(
        async (active) => {
            try {
                const editorApp = active.app.pages[pageId].editor.app;
                const id = await editorApp.id;
                const requests = await editorApp.requests;
                return id === "rest-client" && Array.isArray(requests) ? { id, requests } : null;
            } catch {
                return null;
            }
        },
        (value) => value !== null,
        { timeout: 15000 },
    );
    return model;
}

export async function closePage(ctx, pageId) {
    await closeBoardPage(ctx, pageId);
}
