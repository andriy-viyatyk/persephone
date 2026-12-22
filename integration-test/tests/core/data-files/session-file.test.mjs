// The window's session file (US-2466): damaged at start, and replaced instead of rewritten.
import fs from "node:fs";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import {
    alertMessages, closeAlerts, dataFolder, keptContents, keptCopies, readJson, readText, removeKeptCopies, settle,
} from "./helpers.mjs";

const SESSION = "openFiles0.json";
const SETTINGS = "appSettings.json";

/** Open a throwaway text file and resolve with the page id. */
async function openTextPage(ctx, name) {
    const file = ctx.fixture(`us-2466/${name}`);
    await ctx.app.fs.write(file, "us2466\n");
    await ctx.app.pages.openFile(file);
    const pages = await ctx.waitFor((active) => active.app.pages.all, (list) => list.some((page) => page.title === name));
    return pages.find((page) => page.title === name).id;
}

const sessionHolds = (file, pageId) => !!readJson(file)?.pages?.some((page) => page.id === pageId);

export default [
    test("a damaged session file is kept and reported once", async (ctx) => {
        const data = await dataFolder(ctx);
        const file = path.join(data, SESSION);
        // As a killed in-place write leaves it.
        const cut = '{"schemaVersion": 4, "pages": [{"id": "us2466-cut';
        let pageId;
        try {
            await ctx.restartApp(() => {
                removeKeptCopies(data, SESSION);
                // One window in the list: with a second record (a list an earlier test could not save), closing
                // this window at the next restart would forget its unmodified pages.
                fs.writeFileSync(path.join(data, "openWindows.json"), JSON.stringify([{ index: 0 }]));
                fs.writeFileSync(file, cut);
            });

            const messages = await settle(ctx, alertMessages, (list) => list.some((message) => message.includes(`${SESSION}.`)));
            const copies = keptCopies(data, SESSION);
            ctx.expect({
                copies: keptContents(data, SESSION),
                alertsNamingTheCopy: (messages ?? []).filter((message) => copies.some((name) => message.includes(name))).length,
            }).toEqual({ copies: [cut], alertsNamingTheCopy: 1 });

            // The app works: a page opens and the session is saved again.
            pageId = await openTextPage(ctx, "after-damage.txt");
            await ctx.waitFor(async () => sessionHolds(file, pageId), Boolean);

            await ctx.restartApp();
            await ctx.waitFor((active) => active.app.pages.all, (list) => list.some((page) => page.id === pageId));
            ctx.expect({
                alerts: (await alertMessages(ctx)).filter((message) => message.includes(SESSION)),
                copies: keptCopies(data, SESSION),
            }).toEqual({ alerts: [], copies });
        } finally {
            // A page that did not come back is already reported above; closing it would hide that failure.
            if (pageId && (await ctx.app.pages.all).some((page) => page.id === pageId)) await ctx.app.pages.closePage(pageId);
            removeKeptCopies(data, SESSION);
            await closeAlerts(ctx);
        }
    }, { requires: ["launch"] }),

    test("data files are replaced, not rewritten", async (ctx) => {
        const data = await dataFolder(ctx);
        const session = path.join(data, SESSION);
        const settings = path.join(data, SETTINGS);
        const sessionProbe = path.join(data, "us2466-session-probe.json");
        const settingsProbe = path.join(data, "us2466-settings-probe.json");
        const originalCommand = await ctx.app.settings.get("terminal.command");
        const pageIds = [];
        try {
            pageIds.push(await openTextPage(ctx, "linked-first.txt"));
            await ctx.app.settings.set("terminal.command", "us2466-first");
            await ctx.waitFor(async () => sessionHolds(session, pageIds[0])
                && readJson(settings)?.["terminal.command"] === "us2466-first", Boolean);

            for (const [file, probe] of [[session, sessionProbe], [settings, settingsProbe]]) {
                fs.rmSync(probe, { force: true });
                fs.linkSync(file, probe);
            }
            const before = { session: readText(sessionProbe), settings: readText(settingsProbe) };

            pageIds.push(await openTextPage(ctx, "linked-second.txt"));
            await ctx.app.settings.set("terminal.command", "us2466-second");
            await ctx.waitFor(async () => sessionHolds(session, pageIds[1])
                && readJson(settings)?.["terminal.command"] === "us2466-second", Boolean);

            ctx.expect({
                session: readText(sessionProbe) === before.session,
                settings: readText(settingsProbe) === before.settings,
            }).toEqual({ session: true, settings: true });
        } finally {
            fs.rmSync(sessionProbe, { force: true });
            fs.rmSync(settingsProbe, { force: true });
            await ctx.app.settings.set("terminal.command", originalCommand);
            // The next test file reads the settings file: it must hold the restored value.
            await settle(ctx, async () => readJson(settings)?.["terminal.command"], (value) => value === originalCommand, 5000);
            for (const pageId of pageIds) await ctx.app.pages.closePage(pageId);
        }
    }),
];
