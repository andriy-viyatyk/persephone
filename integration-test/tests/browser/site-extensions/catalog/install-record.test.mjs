import { randomUUID } from "node:crypto";
import { cp, mkdir, readdir, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../../lib/context.mjs";
import { addSourceThroughSettings, createRemote, git, removeFixture, removeSourceThroughSettings } from "../../../helpers/git-catalog.mjs";
import {
    answerDialog, closePublishDialog, confirmedCall, publishItem, pushToRemote, readRecords, releaseItem, setTestGitIdentity, waitRecord,
} from "../../../helpers/catalog-items.mjs";
import { dismissAlerts } from "../../../helpers/sidebar-helpers.mjs";
import { assertFixtureJunction, hubAction, hubOutcome, makeJunction, removeJunction } from "../../../helpers/linked-items.mjs";

const RECORDS = "installedSiteExtensions.json";
const newId = (label) => `us2472-${label}-${randomUUID().slice(0, 8)}`;
const manifest = (id, version, hosts) => JSON.stringify({ name: `Synthetic ${id}`, version, description: "Synthetic fixture", hosts, script: "extension.js" }, null, 2);
const files = (id, version, hosts = [`${id}.example`]) => ({
    [`site-extensions/${id}/manifest.json`]: manifest(id, version, hosts),
    [`site-extensions/${id}/extension.js`]: `// Synthetic ${version}\n`,
});
const catalog = (...ids) => JSON.stringify({ schemaVersion: 1, siteExtensions: ids.map((id) => ({ id, path: `site-extensions/${id}` })) });

async function begin(ctx, label) {
    const base = ctx.fixture(`us2472/${label}`);
    await rm(base, { recursive: true, force: true });
    const state = { base, previousPath: await ctx.app.settings.get("site-extensions.path"), source: undefined };
    await useFolder(ctx, path.join(base, "a"), true);
    return state;
}

/** Point the app at another extensions folder and let it bind that folder. */
async function useFolder(ctx, folder, create) {
    if (create) await ctx.app.fs.mkdir(folder);
    await ctx.app.settings.set("site-extensions.path", folder);
    await ctx.app.siteExtensions.list();
}

async function finish(ctx, state, slug) {
    await closePublishDialog(ctx);
    await dismissAlerts(ctx); // an error notification stays and covers the toolbar of the next test
    if (state.source) await removeSourceThroughSettings(ctx, state.source.key);
    await removeFixture(slug);
    await ctx.app.settings.set("site-extensions.path", state.previousPath);
    await rm(state.base, { recursive: true, force: true });
}

async function install(ctx, id) {
    await confirmedCall(ctx, "siteExtensions.catalog.install", [id], "Install site extension?", "Install…");
    await ctx.waitFor((active) => active.app.siteExtensions.list(), (items) => items.some((item) => item.id === id && item.trustState === "trusted"), { timeout: 30000 });
}

async function withInstalled(ctx, label, run) {
    const id = newId(label); const slug = id; let state;
    try {
        state = await begin(ctx, id);
        const remote = await createRemote(slug, { "extensions-catalog.json": catalog(id) });
        await pushToRemote(remote, files(id, "1.0.0"), `extensions/${id}/v1.0.0`);
        state.source = await addSourceThroughSettings(ctx, slug, slug);
        await ctx.app.siteExtensions.catalog.refresh();
        await install(ctx, id);
        await run(ctx, { id, remote, state });
    } finally { if (state) await finish(ctx, state, slug); }
}

export default [
    test("US-2472 a site extension installed from a catalog can be edited and released", async (ctx) => {
        await withInstalled(ctx, "release", async (_ctx, { id, remote, state }) => {
            setTestGitIdentity(ctx);
            const root = path.join(state.base, "a", id);
            await ctx.app.fs.write(path.join(root, "extension.js"), "// Edited after install\n");
            const released = await releaseItem(ctx, "siteExtension", id, "1.0.1");
            ctx.expect(released.error).toBe("");
            ctx.expect(released.outcome).toContain("Completed successfully.");
            const tag = `extensions/${id}/v1.0.1`;
            ctx.expect(git(["--git-dir", remote.bare, "show", `refs/tags/${tag}:site-extensions/${id}/extension.js`])).toContain("Edited after install");
            const commit = git(["--git-dir", remote.bare, "rev-parse", `refs/tags/${tag}^{}`]);
            const record = await waitRecord(ctx, RECORDS, id, (value) => value?.version === "1.0.1");
            ctx.expect(record).toMatchObject({ root, ref: { kind: "release", tag }, commit });
            await confirmedCall(ctx, "siteExtensions.remove", [id], "Remove site extension", "Delete");
        });
    }, { requires: ["launch", "git"] }),

    test("US-2472 a changed extensions folder can be installed into, and a copied folder can be removed", async (ctx) => {
        await withInstalled(ctx, "copied", async (_ctx, { id, state }) => {
            const [a, b, c] = ["a", "b", "c"].map((name) => path.join(state.base, name));
            // Left in place: the new folder does not have the item, so it can be installed there.
            await useFolder(ctx, b, true);
            ctx.expect((await ctx.app.siteExtensions.list()).some((item) => item.id === id)).toBe(false);
            await install(ctx, id);
            await waitRecord(ctx, RECORDS, id, (record) => record?.root === path.join(b, id));
            ctx.expect(await ctx.app.fs.exists(path.join(a, id, "manifest.json"))).toBe(true);
            // Copied: Remove deletes the copy in the bound folder and the record, once.
            await cp(b, c, { recursive: true });
            await useFolder(ctx, c);
            await confirmedCall(ctx, "siteExtensions.remove", [id], "Remove site extension", "Delete");
            await ctx.waitFor(async () => (await readRecords(ctx, RECORDS)).some((record) => record.id === id), (present) => present === false);
            ctx.expect(await ctx.app.fs.exists(path.join(c, id))).toBe(false);
            ctx.expect(await ctx.app.fs.exists(path.join(b, id, "manifest.json"))).toBe(true);
        });
    }, { requires: ["launch", "git"] }),

    test("US-2472 a moved extensions folder keeps the catalog record and can be updated", async (ctx) => {
        await withInstalled(ctx, "moved", async (_ctx, { id, remote, state }) => {
            const [a, d] = ["a", "d"].map((name) => path.join(state.base, name));
            await rename(a, d);
            await useFolder(ctx, d);
            await pushToRemote(remote, files(id, "1.1.0"), `extensions/${id}/v1.1.0`);
            await ctx.app.siteExtensions.catalog.refresh();
            await confirmedCall(ctx, "siteExtensions.catalog.update", [id], "Update site extension?", "Update…");
            const record = await waitRecord(ctx, RECORDS, id, (value) => value?.version === "1.1.0");
            ctx.expect(record.root).toBe(path.join(d, id));
            ctx.expect(await readFile(path.join(d, id, "extension.js"), "utf8")).toContain("1.1.0");
            await confirmedCall(ctx, "siteExtensions.remove", [id], "Remove site extension", "Delete");
        });
    }, { requires: ["launch", "git"] }),

    test("US-2472 a refused update of a published extension goes back although the branch has moved", async (ctx) => {
        const id = newId("revert"); const owner = newId("owner"); const slug = id; const shared = `${owner}.example`;
        let state;
        try {
            setTestGitIdentity(ctx);
            state = await begin(ctx, id);
            const root = path.join(state.base, "a", id);
            await ctx.app.fs.mkdir(root);
            await ctx.app.fs.write(path.join(root, "manifest.json"), manifest(id, "1.0.0", [`${id}.example`]));
            await ctx.app.fs.write(path.join(root, "extension.js"), "// Synthetic 1.0.0\n");
            await ctx.app.siteExtensions.create(owner, { name: "Synthetic host owner", hosts: [shared] });
            const remote = await createRemote(slug, { "extensions-catalog.json": catalog() });
            state.source = await addSourceThroughSettings(ctx, slug, slug);
            ctx.expect((await publishItem(ctx, "siteExtension", id, slug)).error).toBe("");
            const published = await waitRecord(ctx, RECORDS, id, (value) => value?.ref?.kind === "branch");

            // The next release moves the branch tip and asks for a host that another extension owns.
            await pushToRemote(remote, files(id, "1.1.0", [`${id}.example`, shared]), `extensions/${id}/v1.1.0`);
            await ctx.app.siteExtensions.catalog.refresh();
            await ctx.app.pages.showToolsHubPage({ tab: "site-extensions" });
            await ctx.call("window.screen.click", ['[data-name="site-extensions-refresh"]'], { dialog: true });
            const update = `[data-name="catalog-siteExtension-update-${id}"]`;
            await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => Boolean(document.querySelector('${update}'))`), Boolean);
            await ctx.call("window.screen.evaluate", [`() => document.querySelectorAll('[data-type="notification"]').forEach((toast) => toast.setAttribute("data-test-seen", ""))`], { dialog: true });
            await ctx.call("window.screen.click", [update], { dialog: true });
            await answerDialog(ctx, "Update site extension?", "Update…");
            const toast = await ctx.waitFor((active) => active.call("window.screen.evaluate", [`() => Array.from(document.querySelectorAll('[data-type="notification"]:not([data-test-seen])')).map((item) => item.textContent).join("\\n")`], { dialog: true }),
                (text) => text.trim().length > 0, { timeout: 30000, dialog: true });
            ctx.expect(toast).not.toContain("Rollback failed");
            ctx.expect(await readFile(path.join(root, "extension.js"), "utf8")).toContain("1.0.0");
            ctx.expect(await readFile(path.join(root, "manifest.json"), "utf8")).not.toContain(shared);
            ctx.expect((await readRecords(ctx, RECORDS)).find((record) => record.id === id)).toEqual(published);
            await confirmedCall(ctx, "siteExtensions.remove", [id], "Remove site extension", "Remove");
        } finally { if (state) await finish(ctx, state, slug); }
    }, { requires: ["launch", "git"] }),

    test("US-2618 an extensions folder behind a junction can be updated and removed", async (ctx) => {
        const id = newId("behind"); const slug = id; let state; let link;
        try {
            state = await begin(ctx, id);
            const real = path.join(state.base, "real"); link = path.join(state.base, "linked");
            await mkdir(real, { recursive: true });
            makeJunction(ctx, real, link);
            await useFolder(ctx, link);
            const remote = await createRemote(slug, { "extensions-catalog.json": catalog(id) });
            await pushToRemote(remote, files(id, "1.0.0"), `extensions/${id}/v1.0.0`);
            state.source = await addSourceThroughSettings(ctx, slug, slug);
            await ctx.app.siteExtensions.catalog.refresh();
            await install(ctx, id);
            await pushToRemote(remote, files(id, "1.1.0"), `extensions/${id}/v1.1.0`);
            await ctx.app.siteExtensions.catalog.refresh();
            assertFixtureJunction(ctx, link);
            await confirmedCall(ctx, "siteExtensions.catalog.update", [id], "Update site extension?", "Update…");
            await waitRecord(ctx, RECORDS, id, (value) => value?.version === "1.1.0");
            ctx.expect(await readFile(path.join(real, id, "extension.js"), "utf8")).toContain("1.1.0");
            await confirmedCall(ctx, "siteExtensions.remove", [id], "Remove site extension", "Delete");
            await ctx.waitFor(async () => (await readRecords(ctx, RECORDS)).some((record) => record.id === id), (present) => present === false);
            ctx.expect(await ctx.app.fs.exists(path.join(real, id))).toBe(false);
        } finally {
            if (link) removeJunction(link);
            if (state) await finish(ctx, state, slug);
        }
    }, { requires: ["launch", "git"] }),

    test("US-2618 an item folder that became a junction is not touched", async (ctx) => {
        let link;
        try {
            await withInstalled(ctx, "itemlink", async (_ctx, { id, remote, state }) => {
                const root = path.join(state.base, "a", id);
                const keep = path.join(state.base, "keep");
                await rename(root, keep);
                link = makeJunction(ctx, keep, root);
                try {
                    const snapshot = async () => ({ names: (await readdir(keep)).sort(), script: await readFile(path.join(keep, "extension.js"), "utf8") });
                    const before = await snapshot();
                    const record = (await readRecords(ctx, RECORDS)).find((value) => value.id === id);
                    await pushToRemote(remote, files(id, "1.1.0"), `extensions/${id}/v1.1.0`);
                    await ctx.app.siteExtensions.catalog.refresh();
                    await ctx.app.pages.showToolsHubPage({ tab: "site-extensions" });
                    await ctx.call("window.screen.click", ['[data-name="site-extensions-refresh"]'], { dialog: true });

                    assertFixtureJunction(ctx, link);
                    await hubAction(ctx, `[data-name="catalog-siteExtension-update-${id}"]`, "Update site extension?", "Update…");
                    const update = await hubOutcome(ctx);
                    ctx.expect(await snapshot()).toEqual(before);
                    ctx.expect(update.toast).toContain("is a link");

                    assertFixtureJunction(ctx, link);
                    await hubAction(ctx, `[data-name="site-extension-remove-${id}"]`, "Remove site extension", "Delete");
                    const removal = await hubOutcome(ctx);
                    ctx.expect(await snapshot()).toEqual(before);
                    ctx.expect(removal.toast).toContain("is a link");
                    ctx.expect((await readRecords(ctx, RECORDS)).find((value) => value.id === id)).toEqual(record);
                } finally { removeJunction(link); } // before finish() deletes the test folder
            });
        } finally { if (link) removeJunction(link); }
    }, { requires: ["launch", "git"] }),
];
