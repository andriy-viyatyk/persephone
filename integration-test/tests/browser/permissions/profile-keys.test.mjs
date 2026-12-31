// Saved site permissions of profiles whose storage folder name differs from the display name (US-2481).
import fs from "node:fs";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { MENU_ROW, MENU_ROW_LABEL } from "../../helpers/ui-parts.mjs";
import { activatePage, closeBrowserPage, fixturePage, openBrowserPage } from "../helpers.mjs";

const PERMISSIONS_BUTTON = '[data-name="browser-profile-permissions"]';
const TAGGED_BUTTON = '[data-us2481="target"]';
const REVOKE_ALL = "Revoke all site permissions";
const NO_PERMISSIONS = "No saved site permissions";
const COLOR = "Dodger Blue";

/** Electron's folder form of a name made of letters, digits, spaces and `-`, computed without the app's code. */
function expectedKey(name) {
    return encodeURIComponent(name.replace(/[A-Z]/g, (letter) => letter.toLowerCase()));
}

function readProfiles(ctx) {
    return ctx.app.settings.get("browser-profiles");
}

async function addProfile(ctx, name) {
    await ctx.app.settings.set("browser-profiles", [...await readProfiles(ctx), { name, color: COLOR }]);
}

/** Tag one control of the profile's header row in Settings: its permissions button or its last control, Remove. */
async function tagProfileControl(ctx, name, control) {
    await ctx.app.pages.showSettingsPage();
    await ctx.waitFor(
        (active) => active.app.window.screen.evaluate(`() => {
            document.querySelectorAll('[data-us2481]').forEach((element) => element.removeAttribute('data-us2481'));
            const button = [...document.querySelectorAll(${JSON.stringify(PERMISSIONS_BUTTON)})]
                .find((element) => element.getClientRects().length && element.parentElement.textContent.includes(${JSON.stringify(name)}));
            if (!button) return false;
            const target = ${JSON.stringify(control)} === "remove" ? button.parentElement.lastElementChild : button;
            target.setAttribute('data-us2481', 'target');
            return true;
        }`),
        (tagged) => tagged === true,
    );
}

function menuLabels(ctx) {
    return ctx.app.window.screen.evaluate(`() => [...document.querySelectorAll(${JSON.stringify(MENU_ROW)})]
        .map((row) => row.querySelector('${MENU_ROW_LABEL}').textContent.trim())`);
}

/** Open the profile's site permission menu and return its labels. */
async function openSettingsMenu(ctx, name) {
    await tagProfileControl(ctx, name, "permissions");
    await ctx.app.window.screen.click(TAGGED_BUTTON);
    return await ctx.waitFor((active) => menuLabels(active), (labels) => labels.length > 0);
}

async function closeSettingsMenu(ctx) {
    if (!(await menuLabels(ctx)).length) return;
    await ctx.app.window.screen.pressKey("Escape");
    await ctx.waitFor((active) => menuLabels(active), (labels) => labels.length === 0);
}

async function revokeAll(ctx) {
    await ctx.app.window.screen.click(`${MENU_ROW}:has-text(${JSON.stringify(REVOKE_ALL)})`);
    await ctx.waitFor((active) => menuLabels(active), (labels) => labels.length === 0);
}

async function removeProfile(ctx, name) {
    await tagProfileControl(ctx, name, "remove");
    await ctx.call("window.screen.click", [TAGGED_BUTTON], { dialog: true });
    await ctx.call("dialogs[0].click", ["Delete"], { dialog: true });
    await ctx.waitFor(
        (active) => readProfiles(active),
        (profiles) => !profiles.some((profile) => profile.name === name),
    );
}

async function openProfilePage(ctx, name) {
    const page = await openBrowserPage(ctx, fixturePage(ctx, "permissions", "notifications.html"), { profile: name });
    await page.editor.waitFor({ selector: "#request-notification" });
    return page;
}

function notificationPermission(page) {
    return page.editor.evaluate("() => Notification.permission");
}

async function allowNotifications(ctx, page) {
    await page.editor.click("#request-notification");
    await activatePage(ctx, page.id);
    await ctx.waitFor(
        (active) => active.app.window.screen.evaluate(`() => {
            const button = document.querySelector('[data-name="permission-allow"]');
            return Boolean(button && button.getClientRects().length);
        }`),
        (visible) => visible === true,
    );
    await ctx.app.window.screen.click('[data-name="permission-allow"]');
    await page.editor.waitFor({ text: "granted" });
}

async function cleanup(ctx, pages, profiles) {
    try { await ctx.call("dialogs[0].cancel", [], { dialog: true }); } catch { /* no dialog */ }
    try { await closeSettingsMenu(ctx); } catch { /* cleanup must not hide the test's own error */ }
    for (const page of pages) await closeBrowserPage(ctx, page);
    if (profiles) await ctx.app.settings.set("browser-profiles", profiles);
}

export default [
    test("a profile with a capital, a space and an accent lists, revokes and deletes its permissions", async (ctx) => {
        const name = "US-2481 Work Két";
        const origin = new URL(ctx.httpUrl("/")).origin;
        const originalProfiles = await readProfiles(ctx);
        let page;
        try {
            await addProfile(ctx, name);
            page = await openProfilePage(ctx, name);
            await allowNotifications(ctx, page);

            ctx.expect(await openSettingsMenu(ctx, name)).toContain(origin);
            await revokeAll(ctx);
            ctx.expect(await openSettingsMenu(ctx, name)).toEqual([NO_PERMISSIONS]);
            await closeSettingsMenu(ctx);

            await activatePage(ctx, page.id);
            await page.editor.reload();
            await page.editor.waitFor({ selector: "#request-notification" });
            ctx.expect(await notificationPermission(page) === "granted").toBe(false);

            await allowNotifications(ctx, page);
            await closeBrowserPage(ctx, page);
            page = undefined;
            await removeProfile(ctx, name);
            await addProfile(ctx, name);
            page = await openProfilePage(ctx, name);
            ctx.expect(await notificationPermission(page) === "granted").toBe(false);
            ctx.expect(await openSettingsMenu(ctx, name)).toEqual([NO_PERMISSIONS]);
        } finally {
            await cleanup(ctx, [page], originalProfiles);
        }
    }),

    test("decisions already in the file are found after a start", async (ctx) => {
        const names = ["US-2481 Old Két", "US-2481 Робочий профіль"];
        const origin = new URL(ctx.httpUrl("/")).origin;
        const file = path.join((await ctx.app.main.runtime.paths).userData, "data", "browser-permissions.json");
        const savedKeys = () => Object.keys(JSON.parse(fs.readFileSync(file, "utf8")).profiles);
        let originalProfiles;
        let page;
        try {
            await ctx.restartApp(() => fs.writeFileSync(file, JSON.stringify({
                version: 1,
                profiles: Object.fromEntries(names.map((name) => [expectedKey(name), { [origin]: { notifications: "allow" } }])),
            })));
            originalProfiles = await readProfiles(ctx);
            for (const name of names) await addProfile(ctx, name);

            for (const name of names) {
                page = await openProfilePage(ctx, name);
                ctx.expect(await notificationPermission(page)).toBe("granted");
                ctx.expect(await openSettingsMenu(ctx, name)).toContain(origin);
                await revokeAll(ctx);
                await ctx.waitFor(() => savedKeys(), (keys) => !keys.includes(expectedKey(name)));
                await closeBrowserPage(ctx, page);
                page = undefined;
            }
        } finally {
            await cleanup(ctx, [page], originalProfiles);
        }
    }, { requires: ["launch"] }),
];
