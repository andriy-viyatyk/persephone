import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../../lib/context.mjs";
import { addSourceThroughSettings, createRemote, git, readRefs, removeFixture, removeSourceThroughSettings, repoPathFor } from "../../../helpers/git-catalog.mjs";

const HUB = "tools-hub-page";
const OWNED_HOST = "us2473-owned.example";
const shortId = (label) => `us2473-${label}-${randomUUID().slice(0, 8)}`;
const extensionFiles = (id, version, hosts) => ({
    [`site-extensions/${id}/manifest.json`]: JSON.stringify({ name: id, version, description: "US-2473 extension fixture", hosts, script: "extension.js" }),
    [`site-extensions/${id}/extension.js`]: `// version ${version}`,
});

async function answer(ctx, title, button) {
    await ctx.waitFor((active) => active.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => ""), (value) => value === title, { dialog: true });
    await ctx.call("dialogs[0].click", [button], { dialog: true });
}

const alertCount = async (active, text) => (await active.app.ui.alerts.list()).filter((alert) => alert.message.includes(text)).length;

/** A failed card action is reported as a notification; `seen` is the number that was there before the action. */
async function waitForAlert(ctx, text, seen) {
    await ctx.waitFor((active) => alertCount(active, text), (count) => count > seen, { timeout: 60000 });
}

async function dismissAlerts(ctx) {
    const close = `document.querySelectorAll('[role="alert"] [data-part="close"] button')`;
    await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => { const buttons = ${close}; buttons.forEach((b) => b.click()); return buttons.length; }`),
        (count) => count === 0);
}

async function pressCard(ctx, id) {
    const selector = `[data-name="catalog-search-siteExtension-${id}"]`;
    await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => document.querySelector(${JSON.stringify(selector)})?.disabled === false`), Boolean);
    await ctx.call("window.screen.click", [selector], { dialog: true });
}

const installedRefs = async (repo) => (await readRefs(repo)).filter((ref) => ref.startsWith("refs/persephone/installed/"));

export default [
    test("US-2473 a failed check or trust step takes a site extension install or update back completely", async (ctx) => {
        const local = shortId("local");
        const clash = shortId("clash");
        const updated = shortId("updated");
        const untrusted = shortId("untrusted");
        const slug = shortId("revert");
        const folder = ctx.fixture(`us2473/${slug}/site-extensions`);
        const previousPath = await ctx.app.settings.get("site-extensions.path");
        let source; let installed = false;
        try {
            await ctx.app.settings.set("site-extensions.path", folder);
            await ctx.app.siteExtensions.create(local, { name: local, hosts: [OWNED_HOST] });
            const ids = [clash, updated, untrusted];
            const remote = await createRemote(slug, {
                "extensions-catalog.json": JSON.stringify({ schemaVersion: 1, siteExtensions: ids.map((id) => ({ id, path: `site-extensions/${id}` })) }),
                ...extensionFiles(clash, "1.0.0", [OWNED_HOST]),
                ...extensionFiles(updated, "1.0.0", ["us2473-updated.example"]),
                ...extensionFiles(untrusted, "1.0.0", ["us2473-untrusted.example"]),
            }, ids.map((id) => `extensions/${id}/v1.0.0`));
            source = await addSourceThroughSettings(ctx, slug, slug);
            const repo = repoPathFor(ctx, source.key);
            const records = path.join(path.dirname(path.dirname(path.dirname(repo))), "installedSiteExtensions.json");
            const readRecord = async (id) => JSON.parse(await readFile(records, "utf8").catch(() => "[]")).find((record) => record.id === id);
            const listed = async (id) => (await ctx.app.siteExtensions.list()).find((item) => item.id === id);
            const expectNothing = async (id) => {
                ctx.expect(await ctx.app.fs.exists(path.join(folder, id))).toBe(false);
                ctx.expect(await readRecord(id)).toBe(undefined);
                ctx.expect(await listed(id)).toBe(undefined);
            };
            await ctx.app.siteExtensions.catalog.refresh();
            await ctx.app.pages.showToolsHubPage({ tab: "search" });
            await ctx.waitFor((active) => active.app.pages.all, (pages) => pages.some((page) => page.id === HUB));
            await ctx.app.pages[HUB].editor.setSearchTab("site-extensions");

            // Install whose check fails: the release declares a host that the local extension owns.
            let seen = await alertCount(ctx, "hosts conflict");
            await pressCard(ctx, clash);
            await answer(ctx, "Install site extension?", "Install…");
            await waitForAlert(ctx, "hosts conflict", seen);
            await expectNothing(clash);
            ctx.expect(await installedRefs(repo)).toEqual([]);
            await dismissAlerts(ctx);

            // Update whose check fails: files, record and trust stay as they were.
            await pressCard(ctx, updated);
            await answer(ctx, "Install site extension?", "Install…");
            await ctx.waitFor((active) => active.app.siteExtensions.list(), (items) => items.some((item) => item.id === updated && item.trustState === "trusted"));
            installed = true;
            const before = await readRecord(updated);
            for (const [file, content] of Object.entries(extensionFiles(updated, "1.1.0", ["us2473-updated.example", OWNED_HOST]))) {
                await writeFile(path.join(remote.work, file), content, "utf8");
            }
            git(["-C", remote.work, "add", "--all"]);
            git(["-C", remote.work, "commit", "-m", "extension 1.1.0"]);
            git(["-C", remote.work, "tag", `extensions/${updated}/v1.1.0`]);
            git(["-C", remote.work, "push", "origin", "main", "--tags"]);
            await ctx.app.window.screen.click('[data-name="tools-hub-search-refresh"]');
            await ctx.waitFor((active) => active.app.window.screen.evaluate(
                `() => document.querySelector('[data-name="catalog-search-siteExtension-${updated}"]')?.textContent ?? ""`), (text) => text.includes("Update"));
            seen = await alertCount(ctx, "hosts conflict");
            await pressCard(ctx, updated);
            await answer(ctx, "Update site extension?", "Update…");
            await waitForAlert(ctx, "hosts conflict", seen);
            ctx.expect(await readRecord(updated)).toEqual(before);
            ctx.expect(await ctx.callText("fs.read", [path.join(folder, updated, "extension.js")])).toBe("// version 1.0.0");
            ctx.expect(await listed(updated)).toMatchObject({ version: "1.0.0", trustState: "trusted" });
            await dismissAlerts(ctx);

            // Install whose trust step fails after main has recorded and checked out the item.
            await ctx.script(`const bridge = window.electron.ipcRenderer; const original = bridge.sendMessage;
                bridge.sendMessage = (channel, args, id) => {
                    if (channel !== "trustSiteExtension") return original.call(bridge, channel, args, id);
                    setTimeout(() => require("electron").ipcRenderer.emit("endpoint-reply", {}, { id, ok: false, error: { message: "us2473 trust refused" } }), 0);
                };
                window.__us2473trust = { restore: () => { bridge.sendMessage = original; } };
                return true;`);
            const refsBefore = await installedRefs(repo);
            seen = await alertCount(ctx, "us2473 trust refused");
            await pressCard(ctx, untrusted);
            await answer(ctx, "Install site extension?", "Install…");
            await waitForAlert(ctx, "us2473 trust refused", seen);
            await expectNothing(untrusted);
            ctx.expect(await installedRefs(repo)).toEqual(refsBefore);
        } finally {
            try { await ctx.script("window.__us2473trust?.restore(); delete window.__us2473trust; return true;"); } catch { /* Cleanup only. */ }
            try { await ctx.call("dialogs[0].cancel", [], { dialog: true }); } catch { /* No dialog. */ }
            await dismissAlerts(ctx).catch(() => undefined);
            for (const id of installed ? [updated, local] : [local]) {
                try {
                    await ctx.call("siteExtensions.remove", [id], { dialog: true });
                    await answer(ctx, "Remove site extension", "Delete");
                    await ctx.waitFor((active) => active.app.siteExtensions.list(), (items) => !items.some((item) => item.id === id));
                } catch (error) { ctx.log(`US-2473 cleanup could not remove ${id}: ${String(error)}`); }
            }
            try { await ctx.app.pages.closePage(HUB); } catch { /* Not open. */ }
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(slug);
            try { await ctx.app.settings.set("site-extensions.path", previousPath); } catch { /* Cleanup only. */ }
            try { await ctx.app.fs.removeDir(folder, true); } catch { /* Never created. */ }
        }
    }, { requires: ["launch", "git"] }),
];
