import { test } from "../../../lib/context.mjs";
import { closeShellPage } from "../../helpers/shell-helpers.mjs";
import { inMain } from "../../helpers/main-script.mjs";

const settingsPageId = "settings-page";
const settingsEditorId = "settings-view";

async function openSettingsFromMenu(ctx) {
    const before = await ctx.app.pages.all;
    const beforeIds = new Set(before.map((page) => page.id));

    await ctx.app.window.openMenuBar();
    await ctx.waitFor(
        (active) => active.app.window.screen.evaluate("() => { const node = document.querySelector('[data-name=\\\"menubar-settings\\\"]'); return Boolean(node && node.getBoundingClientRect().width && node.getBoundingClientRect().height); }"),
        Boolean,
    );
    await ctx.app.window.screen.click('[data-name="menubar-settings"]');
    await ctx.waitFor(
        (active) => active.app.pages.all,
        (pages) => pages.some((page) => page.id === settingsPageId && page.editor === settingsEditorId),
    );
    await ctx.waitFor(
        (active) => active.app.window.screen.evaluate("() => Boolean(document.querySelector('[data-name=\\\"settings-root\\\"]'))"),
        Boolean,
    );

    return beforeIds;
}

async function closeCreatedSettingsPage(ctx, beforeIds) {
    if (beforeIds.has(settingsPageId)) return;
    const pages = await ctx.app.pages.all;
    if (!pages.some((page) => page.id === settingsPageId)) return;

    await closeShellPage(ctx, settingsPageId);
    await ctx.waitFor((active) => active.app.pages.all, (current) => !current.some((page) => page.id === settingsPageId));
}

async function settingsSectionIntersectsPanels(ctx, selector) {
    return ctx.app.window.screen.evaluate(`() => {
        const section = document.querySelector(${JSON.stringify(selector)});
        const panels = document.querySelector('[data-name="settings-panels"]');
        if (!section || !panels) return false;
        const sectionRect = section.getBoundingClientRect();
        const panelsRect = panels.getBoundingClientRect();
        return sectionRect.bottom > panelsRect.top && sectionRect.top < panelsRect.bottom;
    }`);
}

async function selectedTreeSection(ctx, sectionId) {
    const name = `settings-content-section-${sectionId}`;
    return ctx.app.window.screen.evaluate(`() => {
        const item = Array.from(document.querySelectorAll('[role="treeitem"]'))
            .find((node) => node.dataset.name === ${JSON.stringify(name)});
        return item?.getAttribute('aria-selected') === 'true';
    }`);
}

const CLEAR_DATA_CHANNEL = "browser:clear-profile-data";
const DIALOG_CHANNEL = "showOpenFileDialog";
const PROFILES_SECTION = '[data-name="settings-section-browser-profiles"]';

/** Make "Clear Data" fail in the main process of the test app until the returned function runs. */
async function failClearData(ctx) {
    await inMain(ctx, `
        const handlers = electron.ipcMain._invokeHandlers;
        globalThis.__us2534ClearData = handlers.get("${CLEAR_DATA_CHANNEL}");
        electron.ipcMain.removeHandler("${CLEAR_DATA_CHANNEL}");
        electron.ipcMain.handle("${CLEAR_DATA_CHANNEL}", () => { throw new Error("US-2534 made-up clear failure"); });
        return typeof globalThis.__us2534ClearData;
    `);
    return () => inMain(ctx, `
        if (globalThis.__us2534ClearData) electron.ipcMain._invokeHandlers.set("${CLEAR_DATA_CHANNEL}", globalThis.__us2534ClearData);
        return true;
    `);
}

/** Make the open-file dialog request fail without showing a dialog. */
async function failOpenFileDialog(ctx) {
    const count = await inMain(ctx, `
        globalThis.__us2534Failures = 0;
        globalThis.__us2534Dialog = electron.ipcMain.listeners("${DIALOG_CHANNEL}");
        electron.ipcMain.removeAllListeners("${DIALOG_CHANNEL}");
        electron.ipcMain.on("${DIALOG_CHANNEL}", (event, _args, id) => event.reply("endpoint-reply",
            { id, ok: false, error: { code: "error", message: \`US-2534 made-up dialog failure \${++globalThis.__us2534Failures}\` } }));
        return globalThis.__us2534Dialog.length;
    `);
    // Without one replaced listener a click could open a native dialog.
    ctx.expect(count).toBe(1);
    return () => inMain(ctx, `
        electron.ipcMain.removeAllListeners("${DIALOG_CHANNEL}");
        for (const listener of globalThis.__us2534Dialog) electron.ipcMain.on("${DIALOG_CHANNEL}", listener);
        return true;
    `);
}

/** Script text: the row root of the profile `name` in the Browser Profiles section, as `row`. */
function profileRow(name) {
    return `const label = Array.from(document.querySelectorAll('${PROFILES_SECTION} span'))
        .find((node) => node.textContent === ${JSON.stringify(name)});
    const row = label?.parentElement?.parentElement?.parentElement;`;
}

function notificationCount(ctx, part) {
    return ctx.app.window.screen.evaluate(`() => Array.from(document.querySelectorAll('[data-type="notification"]'))
        .filter((node) => node.textContent.includes(${JSON.stringify(part)})).length`);
}

/** A settings page with one made-up browser profile. */
async function withProfile(ctx, name, run) {
    const original = await ctx.app.settings.get("browser-profiles");
    const beforeIds = new Set((await ctx.app.pages.all).map((page) => page.id));
    try {
        await ctx.app.settings.set("browser-profiles", [...original, { name, color: "#1e90ff" }]);
        await ctx.app.pages.showSettingsPage();
        await ctx.waitFor(
            (active) => active.app.window.screen.evaluate(`() => { ${profileRow(name)} return Boolean(row); }`),
            Boolean,
        );
        await run();
    } finally {
        await cancelDialog(ctx);
        await ctx.app.settings.set("browser-profiles", original);
        await closeCreatedSettingsPage(ctx, beforeIds);
    }
}

/** A click that opens a confirmation: the reply may arrive with the dialog already open. */
function clickAndAsk(ctx, script) {
    return ctx.call("window.screen.evaluate", [script], { dialog: true });
}

async function cancelDialog(ctx) {
    await ctx.call("dialogs[0].cancel", [], { dialog: true }).catch(() => {});
}

async function confirmDialog(ctx, button) {
    await ctx.waitFor(
        (active) => active.callText("dialogs[0].message", undefined, { dialog: true }).catch(() => ""),
        (message) => message.includes("us2534"),
        { dialog: true },
    );
    await ctx.call("dialogs[0].click", [button], { dialog: true });
}

export default [
    test("Settings page opens from the Menu Bar gear", async (ctx) => {
        const beforeIds = new Set((await ctx.app.pages.all).map((page) => page.id));
        try {
            await ctx.app.window.openMenuBar();
            await ctx.waitFor(
                (active) => active.app.window.screen.evaluate("() => Boolean(document.querySelector('[data-name=\\\"menubar-settings\\\"]'))"),
                Boolean,
            );
            await ctx.app.window.screen.click('[data-name="menubar-settings"]');
            const settingsPage = await ctx.waitFor(
                (active) => active.app.pages.all,
                (pages) => pages.find((page) => page.id === settingsPageId && page.editor === settingsEditorId),
            );
            ctx.expect(settingsPage.some((page) => page.id === settingsPageId && page.editor === settingsEditorId)).toBe(true);

            const structure = await ctx.waitFor(
                (active) => active.app.window.screen.evaluate("() => ['settings-root', 'settings-content', 'settings-content-tree', 'settings-panels'].every((name) => document.querySelector(`[data-name=\"${name}\"]`))"),
                Boolean,
            );
            ctx.expect(structure).toBe(true);
        } finally {
            await closeCreatedSettingsPage(ctx, beforeIds);
        }
    }),

    test("Every built-in Settings section has a rendered panel", async (ctx) => {
        const sections = await ctx.app.settings.sections;
        const beforeIds = await openSettingsFromMenu(ctx);
        try {
            const expectedNames = sections.map((section) => section.panelName);
            const missingNames = await ctx.waitFor(
                (active) => active.app.window.screen.evaluate(`() => {
                    const expected = ${JSON.stringify(expectedNames)};
                    const rendered = new Set(Array.from(document.querySelectorAll('[data-name="settings-panels"] [data-part="section-panel"]'))
                        .map((node) => node.dataset.name));
                    return expected.filter((name) => !rendered.has(name));
                }`),
                (missing) => missing.length === 0,
            );
            ctx.expect(missingNames).toEqual([]);
        } finally {
            await closeCreatedSettingsPage(ctx, beforeIds);
        }
    }),

    test("Settings Content tree navigation and panel scroll-spy stay in sync", async (ctx) => {
        const beforeIds = await openSettingsFromMenu(ctx);
        try {
            await ctx.app.window.screen.click('[data-name="settings-content-section-theme"]');
            const themeSelectedAndVisible = await ctx.waitFor(
                async (active) => ({
                    visible: await settingsSectionIntersectsPanels(active, '[data-name="settings-section-theme"]'),
                    selected: await selectedTreeSection(active, "theme"),
                }),
                (state) => state.visible && state.selected,
            );
            ctx.expect(themeSelectedAndVisible.visible).toBe(true);
            ctx.expect(themeSelectedAndVisible.selected).toBe(true);

            // Boards with settings (the bundled Terminal board) add sections after the built-in ones.
            const lastSectionId = await ctx.app.window.screen.evaluate(`() => Array.from(document.querySelectorAll(
                '[data-name="settings-panels"] [data-part="section-panel"]')).at(-1).dataset.name.replace(/^settings-panel-/, "")`);
            ctx.expect(lastSectionId).toBeTruthy();
            await ctx.app.window.screen.evaluate("() => { const panels = document.querySelector('[data-name=\"settings-panels\"]'); panels.scrollTop = panels.scrollHeight; }");
            // The Content tree does not scroll with the panels (EPIC-111), and it draws only the rows
            // in view, so in a short window the last row exists only after the tree is scrolled to it.
            await ctx.app.window.screen.evaluate("() => { const tree = document.querySelector('[data-name=\"settings-content-tree\"] [data-type=\"render-grid-scroll\"]'); tree.scrollTop = tree.scrollHeight; }");
            const lastSelected = await ctx.waitFor(
                (active) => selectedTreeSection(active, lastSectionId),
                Boolean,
            );
            ctx.expect(lastSelected).toBe(true);
        } finally {
            await closeCreatedSettingsPage(ctx, beforeIds);
        }
    }),

    test("settings.highlight points to the setting's section", async (ctx) => {
        const beforeIds = new Set((await ctx.app.pages.all).map((page) => page.id));
        try {
            await ctx.app.settings.highlight("window.close-to-tray");
            await ctx.waitFor(
                (active) => active.app.pages.all,
                (pages) => pages.some((page) => page.id === settingsPageId && page.editor === settingsEditorId),
            );
            const sectionVisible = await ctx.waitFor(
                (active) => settingsSectionIntersectsPanels(active, '[data-name="settings-section-window-behavior"]'),
                Boolean,
            );
            ctx.expect(sectionVisible).toBe(true);
        } finally {
            await closeCreatedSettingsPage(ctx, beforeIds);
        }
    }),

    test("Settings page checkbox and app.settings stay synchronized", async (ctx) => {
        // microphone.clean is shown on every platform; close-to-tray hides without a tray host (CI Xvfb).
        const key = "microphone.clean";
        const original = await ctx.app.settings.get(key);
        const beforeIds = new Set((await ctx.app.pages.all).map((page) => page.id));
        let settingTouched = false;
        try {
            ctx.expect(typeof original).toBe("boolean");
            await openSettingsFromMenu(ctx);
            settingTouched = true;
            await ctx.app.window.screen.click('[data-name="microphone.clean"] [data-type="checkbox"]');
            const uiValue = await ctx.waitFor(
                (active) => active.app.settings.get(key),
                (value) => value === !original,
            );
            ctx.expect(uiValue).toBe(!original);

            await ctx.app.settings.set(key, original);
            const reflectedValue = await ctx.waitFor(
                (active) => active.app.window.screen.evaluate("() => document.querySelector('[data-name=\\\"microphone.clean\\\"] [data-type=\\\"checkbox\\\"]')?.getAttribute('data-checked')"),
                (value) => value === String(original),
            );
            ctx.expect(reflectedValue).toBe(String(original));
        } finally {
            try {
                if (settingTouched) {
                    await ctx.app.settings.set(key, original);
                    await ctx.waitFor((active) => active.app.settings.get(key), (value) => value === original);
                }
            } finally {
                await closeCreatedSettingsPage(ctx, beforeIds);
            }
        }
    }),

    test("View Settings File opens appSettings.json", async (ctx) => {
        const beforeIds = new Set((await ctx.app.pages.all).map((page) => page.id));
        let settingsFilePageId;
        try {
            await openSettingsFromMenu(ctx);
            await ctx.app.window.screen.click('[data-name="settings-view-file"]');
            const pages = await ctx.waitFor(
                (active) => active.app.pages.all,
                (current) => current.find((page) => !beforeIds.has(page.id) && page.filePath?.endsWith("appSettings.json")),
            );
            const settingsFilePage = pages.find((page) => !beforeIds.has(page.id) && page.filePath?.endsWith("appSettings.json"));
            settingsFilePageId = settingsFilePage?.id;
            ctx.expect(settingsFilePageId).toBeTruthy();
        } finally {
            try {
                if (settingsFilePageId) {
                    await closeShellPage(ctx, settingsFilePageId);
                    await ctx.waitFor((active) => active.app.pages.all, (pages) => !pages.some((page) => page.id === settingsFilePageId));
                }
            } finally {
                await closeCreatedSettingsPage(ctx, beforeIds);
            }
        }
    }),

    test("Window Behavior help control exposes its description", async (ctx) => {
        const beforeIds = await openSettingsFromMenu(ctx);
        try {
            const description = await ctx.waitFor(
                (active) => active.app.window.screen.evaluate("() => document.querySelector('[data-name=\\\"settings-section-window-behavior\\\"] [data-type=\\\"help-icon\\\"]')?.getAttribute('aria-description')"),
                (value) => typeof value === "string" && value.trim().length > 0,
            );
            ctx.expect(description.trim().length > 0).toBe(true);
        } finally {
            await closeCreatedSettingsPage(ctx, beforeIds);
        }
    }),

    test("Browser profiles: a failed Clear Data shows a message and no cleared mark", async (ctx) => {
        const name = "us2534-clear-profile";
        await withProfile(ctx, name, async () => {
            const restore = await failClearData(ctx);
            try {
                await clickAndAsk(ctx, `() => { ${profileRow(name)}
                    Array.from(row.firstElementChild.querySelectorAll("button"))
                        .find((button) => button.textContent === "clear data").click(); }`);
                await confirmDialog(ctx, "Clear");
                await ctx.waitFor(
                    (active) => notificationCount(active, `Failed to clear profile "${name}"`),
                    (count) => count > 0,
                );
                const header = await ctx.app.window.screen.evaluate(`() => { ${profileRow(name)}
                    return row.firstElementChild.textContent; }`);
                ctx.expect(header.includes("Cleared")).toBe(false);
            } finally {
                await cancelDialog(ctx);
                await restore();
            }
        });
    }),

    test("Browser profiles: a failed Remove Profile shows a message and keeps the profile", async (ctx) => {
        const name = "us2534-remove-profile";
        await withProfile(ctx, name, async () => {
            const restore = await failClearData(ctx);
            try {
                await clickAndAsk(ctx, `() => { ${profileRow(name)}
                    Array.from(row.firstElementChild.querySelectorAll("button")).at(-1).click(); }`);
                await confirmDialog(ctx, "Delete");
                await ctx.waitFor(
                    (active) => notificationCount(active, `Failed to delete profile "${name}"`),
                    (count) => count > 0,
                );
                const profiles = await ctx.app.settings.get("browser-profiles");
                ctx.expect(profiles.some((profile) => profile.name === name)).toBe(true);
            } finally {
                await cancelDialog(ctx);
                await restore();
            }
        });
    }),

    test("Browser profiles: a failing file dialog shows a message for the bookmarks, Tor and VLC path fields", async (ctx) => {
        const name = "us2534-path-profile";
        const fields = {
            bookmarks: `${profileRow(name)} const host = row.children[1];`,
            tor: `const label = Array.from(document.querySelectorAll('${PROFILES_SECTION} span'))
                    .find((node) => node.textContent === "Tor");
                const host = label.parentElement.parentElement.parentElement.children[1];`,
            vlc: `const host = document.querySelector('[data-name="settings-section-video-player"]');`,
        };
        await withProfile(ctx, name, async () => {
            const restore = await failOpenFileDialog(ctx);
            try {
                const silent = [];
                let expected = 0;
                for (const [field, find] of Object.entries(fields)) {
                    await ctx.app.window.screen.evaluate(`() => { ${find}
                        host.querySelector('[data-type="settings-placeholder"], [data-type="settings-link"]').click(); }`);
                    try {
                        await ctx.waitFor(
                            // At most three toasts are kept, so each failure has its own number.
                            (active) => notificationCount(active, `US-2534 made-up dialog failure ${expected + 1}`),
                            (count) => count > 0,
                            { timeout: 4000 },
                        );
                        expected++;
                    } catch {
                        silent.push(field);
                    }
                }
                ctx.expect(silent).toEqual([]);
            } finally {
                await restore();
            }
        });
    }),
];
