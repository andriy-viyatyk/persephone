export const shellPagePath = (pageId, member) => `pages[${JSON.stringify(pageId)}].${member}`;
export const pagePath = shellPagePath;

export async function focusNeutralWindow(ctx) {
    const focused = await ctx.app.window.screen.evaluate("() => { const hadTabIndex = document.body.hasAttribute('tabindex'); const tabIndex = document.body.getAttribute('tabindex'); document.body.tabIndex = -1; document.body.focus(); const focused = document.activeElement === document.body; if (hadTabIndex) document.body.setAttribute('tabindex', tabIndex); else document.body.removeAttribute('tabindex'); return focused; }");
    ctx.expect(focused).toBe(true);
}

export async function pressWindowShortcut(ctx, key) {
    const priorTabIndex = await ctx.app.window.screen.evaluate("() => ({ present: document.body.hasAttribute('tabindex'), value: document.body.getAttribute('tabindex') })");
    const focused = await ctx.app.window.screen.evaluate("() => { document.body.tabIndex = -1; document.body.focus(); return document.activeElement === document.body; }");
    ctx.expect(focused).toBe(true);
    try {
        await ctx.app.window.screen.pressKey(key);
    } finally {
        const restore = priorTabIndex.present
            ? `document.body.setAttribute('tabindex', ${JSON.stringify(priorTabIndex.value)})`
            : "document.body.removeAttribute('tabindex')";
        await ctx.app.window.screen.evaluate(`() => { ${restore}; }`);
    }
}

export async function pressNativeShortcut(ctx, keyCode, modifiers) {
    const windowIndex = await ctx.app.window.windowIndex;
    const script = `(() => {
        const matches = openWindows.windows.filter((entry) =>
            entry.index === ${JSON.stringify(windowIndex)}
            && !entry.boardRoot
            && entry.window
            && !entry.window.window.isDestroyed()
            && entry.window.window.isVisible()
            && !entry.window.window.webContents.isDevToolsOpened()
        );
        if (matches.length !== 1) throw new Error("Expected exactly one visible non-board app window for test window " + ${JSON.stringify(windowIndex)} + ", got " + matches.length);
        const entry = matches[0];
        const browserWindow = entry.window.window;
        if (openWindows.getWindowIndex(browserWindow) !== ${JSON.stringify(windowIndex)}) throw new Error("Selected app window does not own the test window index");
        const input = { keyCode: ${JSON.stringify(keyCode)}, modifiers: ${JSON.stringify(modifiers)} };
        browserWindow.webContents.sendInputEvent({ type: "keyDown", ...input });
        browserWindow.webContents.sendInputEvent({ type: "keyUp", ...input });
        return { windowIndex: entry.index, visible: browserWindow.isVisible(), devToolsOpen: browserWindow.webContents.isDevToolsOpened() };
    })()`;
    // Main-process scripts are on by default only in dev builds; an installed build (--app / --prod) needs the setting.
    const scriptsEnabled = await ctx.app.settings.get("main.scripting.enabled");
    if (!scriptsEnabled) await ctx.app.settings.set("main.scripting.enabled", true);
    let result;
    try {
        result = await ctx.app.main.script.execute(script);
    } finally {
        if (!scriptsEnabled) await ctx.app.settings.set("main.scripting.enabled", scriptsEnabled);
    }
    ctx.expect(result.isError).toBe(false);
    ctx.expect(result.result.windowIndex).toBe(windowIndex);
    ctx.expect(result.result.visible).toBe(true);
    ctx.expect(result.result.devToolsOpen).toBe(false);
}

export async function waitForPageEditorFocus(ctx, pageId) {
    const slotSelector = `[data-name="page-slot"][data-page-id=${JSON.stringify(pageId)}]`;
    const focused = await ctx.waitFor(
        (activeContext) => activeContext.app.window.screen.evaluate(`() => { const slot = document.querySelector(${JSON.stringify(slotSelector)}); return Boolean(slot && document.activeElement && slot.contains(document.activeElement) && document.activeElement.closest('.monaco-editor')); }`),
        Boolean,
    );
    ctx.expect(focused).toBe(true);
}

export async function openTextPage(ctx, folder, filename, content) {
    const filePath = ctx.fixture(`${folder}/${filename}`);
    await ctx.app.fs.write(filePath, content);
    const page = await ctx.app.pages.openFile(filePath);
    ctx.expect(page.editor).toBe("monaco");
    ctx.expect(await ctx.app.pages[page.id].content).toBe(content);
    return { id: page.id, filePath };
}

export async function replacePageContent(ctx, pageId, content) {
    await ctx.app.pages.showPage(pageId);
    await ctx.app.window.screen.click(`[data-name="page-slot"][data-page-id=${JSON.stringify(pageId)}] [data-name="page-editor"]`);
    await ctx.app.window.screen.pressKey("Control+A");
    await ctx.app.pages[pageId].editor.replaceSelection(content);
}

export async function addFileBackedPage(ctx, folder, filename, content) {
    const filePath = ctx.fixture(`${folder}/${filename}`);
    await ctx.app.fs.write(filePath, content);
    const page = await ctx.app.pages.addEmptyPage();
    ctx.expect(await ctx.app.pages.navigatePageTo(page.id, filePath)).toBe(true);
    ctx.expect(await ctx.app.pages[page.id].filePath).toBe(filePath);
    ctx.expect(await ctx.callText(`pages[${JSON.stringify(page.id)}].content`)).toBe(content);
    ctx.expect(await ctx.app.pages[page.id].modified).toBe(false);
    return { id: page.id, filePath };
}

export async function readTabOrder(ctx) {
    return ctx.app.window.screen.evaluate('() => Array.from(document.querySelectorAll(\'[data-name="page-tabs"] [data-page-id]\')).map((tab) => tab.dataset.pageId)');
}

export async function openTabMenu(ctx, pageId) {
    await closeTabMenu(ctx);
    // A tab's own element in either strip: the main strip or the right-pinned chips.
    await ctx.call("window.screen.click", [`[data-name="page-tab"][data-page-id="${pageId}"]`, { button: "right" }], { dialog: true });
    await ctx.call("menus[0].items", undefined, { dialog: true });
}

/** Open the Menu Bar on a folder and the context menu of its row. */
export async function openFolderRowMenu(ctx, folderId, label) {
    await ctx.app.window.menuBar.open(folderId);
    await ctx.waitFor((activeContext) => activeContext.app.window.menuBar.selected.id, (id) => id === folderId);
    const selector = '[data-name="menubar-folders"] [role="option"][aria-selected="true"]';
    await ctx.waitFor(
        (activeContext) => activeContext.app.window.screen.evaluate(`() => document.querySelector(${JSON.stringify(selector)})?.textContent.trim() ?? ""`),
        (text) => text.endsWith(label),
    );
    await ctx.call("window.screen.click", [selector, { button: "right" }], { dialog: true });
}

export async function clickTabMenuItem(ctx, itemId) {
    await ctx.call("menus[0].click", [itemId], { dialog: true });
}

export async function closeTabMenu(ctx) {
    await ctx.app.menus[0].close().catch(() => {});
}

export async function expectGroupedPair(ctx, leftPageId, rightPageId) {
    const pair = await ctx.waitFor(
        (activeContext) => activeContext.app.pages.getGroupedPage(leftPageId),
        (group) => group?.id === rightPageId,
        { timeout: 5000 },
    );
    ctx.expect(pair.id).toBe(rightPageId);
    ctx.expect(await ctx.app.pages.getGroupedPage(rightPageId)).toEqual(await ctx.app.pages.findPage(leftPageId));
}

export async function closeOwnedPages(ctx, pageIds) {
    for (const pageId of new Set(Array.from(pageIds).filter(Boolean))) {
        try {
            const result = await ctx.call("pages.closePage", [pageId], { dialog: true });
            if (result === true) {
                await ctx.waitFor((activeContext) => activeContext.app.pages.all, (pages) => !pages.some((page) => page.id === pageId));
                continue;
            }
            const title = await ctx.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => "");
            if (title === "Unsaved Changes") {
                await ctx.call("dialogs[0].click", ["Don't Save"], { dialog: true });
                await ctx.waitFor((activeContext) => activeContext.app.pages.all, (pages) => !pages.some((page) => page.id === pageId));
            }
        } catch {
            // Preserve the original failure; page cleanup is best-effort.
        }
    }
}

export async function closePagesCreatedSince(ctx, existingPageIds) {
    const pages = await ctx.app.pages.all;
    const createdIds = pages.filter((page) => !existingPageIds.has(page.id)).map((page) => page.id);
    await closeOwnedPages(ctx, createdIds);
    // Not "only the old pages": an empty page of the start is gone once a file opened, and the last closed page leaves a new one.
    await ctx.waitFor((activeContext) => activeContext.app.pages.all, (currentPages) => !currentPages.some((page) => createdIds.includes(page.id)));
}

export async function startDialogScript(ctx, source, title) {
    const page = await ctx.app.pages.addEditorPage("monaco", "javascript", title, source);
    await ctx.app.pages.showPage(page.id);
    const result = await ctx.call(shellPagePath(page.id, "runScript"), [], { dialog: true });
    ctx.expect(result?.pending).toBe(true);
    return page.id;
}

export async function closeShellPage(ctx, pageId) {
    if (!pageId) return;
    try {
        let groupedPage;
        try { groupedPage = await ctx.app.pages[pageId].grouped; } catch { /* no grouped page */ }
        if (groupedPage?.id) await closeOwnedPages(ctx, [groupedPage.id]);
        const closed = await ctx.call("pages.closePage", [pageId], { dialog: true });
        if (closed === true) {
            await ctx.waitFor((activeContext) => activeContext.app.pages.all, (pages) => !pages.some((page) => page.id === pageId));
            return;
        }
        const dialogTitle = await ctx.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => "");
        if (dialogTitle === "Unsaved Changes") {
            await ctx.call("dialogs[0].click", ["Don't Save"], { dialog: true });
            await ctx.waitFor((activeContext) => activeContext.app.pages.all, (pages) => !pages.some((page) => page.id === pageId));
            return;
        }
        if (pageId === "settings-page") {
            await ctx.app.window.screen.click('[data-name="page-tabs"] [data-page-id="settings-page"] button');
            await ctx.waitFor((activeContext) => activeContext.app.pages.all, (pages) => !pages.some((page) => page.id === pageId));
        }
    } catch {
        // Preserve the test failure; the area run will report any leaked UI state.
    }
}

export async function closePendingDialog(ctx) {
    await ctx.call("dialogs[0].cancel", [], { dialog: true }).catch(() => {});
}

export async function waitForDialog(ctx, path, predicate, options) {
    // A dialog that has not opened yet answers "No item 0 in dialogs"; keep polling instead of failing on it.
    return ctx.waitFor((activeContext) => activeContext.call(path, undefined, { dialog: true }).catch(() => undefined), predicate, options);
}

export async function closeOrphanedUs2036Pages(ctx) {
    let pages = await ctx.app.pages.all;
    for (const page of pages.filter((entry) => entry.title.startsWith("us-2036-"))) {
        await closeShellPage(ctx, page.id);
    }
    pages = await ctx.app.pages.all;
    const generatedOutputPages = pages.filter((entry) => entry.title === "untitled" && entry.modified);
    await closeOwnedPages(ctx, generatedOutputPages.map((page) => page.id));
}

/** Close a page; a changed one is closed without saving. */
export async function closePage(ctx, pageId) {
    if (!pageId) return;
    const closed = await ctx.call("pages.closePage", [pageId], { dialog: true });
    if (closed?.pending) {
        await ctx.waitFor(
            (activeContext) => activeContext.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => ""),
            (title) => title === "Unsaved Changes",
        );
        await ctx.call("dialogs[0].click", ["Don't Save"], { dialog: true });
    }
    await ctx.waitFor((activeContext) => activeContext.app.pages.all, (pages) => !pages.some((page) => page.id === pageId));
}

const DIALOG_WAIT = { timeout: 10000 };

/** The title of the open dialog, or null. */
export async function dialogTitle(ctx) {
    try { return await ctx.callText("dialogs[0].title", undefined, { dialog: true }); }
    catch { return null; }
}

export const waitDialog = (ctx, title) => ctx.waitFor(
    dialogTitle, (value) => value === title, { ...DIALOG_WAIT, message: `Expected the "${title}" dialog.` },
);

/** Wait for the dialog with this title and click one of its buttons. */
export async function answerDialog(ctx, title, button) {
    await waitDialog(ctx, title);
    await ctx.call("dialogs[0].click", [button], { dialog: true });
}

export async function createTextPage(ctx, title, content) {
    const page = await ctx.app.pages.addEditorPage("monaco", "plaintext", title, content);
    await ctx.app.pages.showPage(page.id);
    await ctx.waitFor("pages.activePage.id", (id) => id === page.id);
    return page.id;
}

export async function renameTab(ctx, id, name) {
    await openTabMenu(ctx, id);
    await clickTabMenuItem(ctx, "rename");
    await ctx.waitFor(dialogTitle, (title) => title === "Rename File", DIALOG_WAIT);
    await ctx.call("window.screen.type", ['[data-name="input-dialog-input"] input', name], { dialog: true });
    await ctx.call("dialogs[0].click", ["Rename"], { dialog: true });
}
