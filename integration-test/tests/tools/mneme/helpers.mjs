// Shared steps of the Mneme tests. Mneme of the test instance runs on port 17700 with its own config file in the test
// profile; every root and every file a test touches is under `ctx.fixture(...)`.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { closePage } from "../../editors/helpers.mjs";

export const CONFIG_PAGE_ID = "mneme-config-page";
export const CONFIG_EDITOR_ID = "mneme-config";
export const ROOT_EDITOR_ID = "mneme-root";
export const MNEME_PORT = 17700;

const PROFILE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../.profile");

export async function openConfigPage(ctx) {
    await ctx.app.pages.showMnemeConfigPage();
    await ctx.waitFor(
        (activeContext) => activeContext.app.pages.all,
        (pages) => pages.some((page) => page.id === CONFIG_PAGE_ID && page.editor === CONFIG_EDITOR_ID),
    );
}

export async function enableMneme(ctx) {
    await ctx.app.settings.set("mneme.port", MNEME_PORT);
    await ctx.app.settings.set("mneme.enabled", true);
    await ctx.waitFor(
        (activeContext) => activeContext.app.pages[CONFIG_PAGE_ID].editor.running,
        (running) => running === true,
        { timeout: 30000, message: "Mneme did not start" },
    );
    await ctx.waitFor(
        (activeContext) => activeContext.app.pages[CONFIG_PAGE_ID].editor.connectionStatus,
        (status) => status === "connected",
        { timeout: 30000, message: "Persephone did not connect to Mneme" },
    );
}

export async function disableMneme(ctx) {
    await ctx.app.settings.set("mneme.enabled", false);
    await ctx.waitFor(
        (activeContext) => activeContext.app.pages[CONFIG_PAGE_ID].editor.running,
        (running) => running === false,
        { timeout: 30000 },
    );
}

export async function closeOwnedPages(ctx, previousPageIds) {
    const pages = await ctx.app.pages.all;
    const ownedIds = pages.filter((page) => !previousPageIds.has(page.id)).map((page) => page.id);
    for (const pageId of ownedIds.reverse()) {
        try {
            await closePage(ctx, pageId);
        } catch {
            // Continue closing pages owned by this test.
        }
    }
}

export async function findPageId(ctx, previousPageIds, editorId) {
    const pages = await ctx.waitFor(
        (activeContext) => activeContext.app.pages.all,
        (currentPages) => currentPages.some((page) => !previousPageIds.has(page.id) && page.editor === editorId),
        { timeout: 15000 },
    );
    return pages.find((page) => !previousPageIds.has(page.id) && page.editor === editorId).id;
}

export async function findTreeRowRef(ctx, name) {
    const snapshot = await ctx.waitFor(
        (activeContext) => activeContext.app.window.screen.snapshot({ interactive: true }),
        (value) => value.split("\n").some((line) => line.includes("treeitem ") && line.includes(name) && /\[ref=e\d+\]/u.test(line)),
        { timeout: 15000 },
    );
    const line = snapshot.split("\n").find((entry) => entry.includes("treeitem ") && entry.includes(name) && /\[ref=e\d+\]/u.test(entry));
    const ref = line?.match(/\[ref=(e\d+)\]/u)?.[1];
    if (!ref) throw new Error(`Could not find the Mneme tree row for ${name}.`);
    return ref;
}

/** The test profile's own Mneme data folder; refuses any profile outside `integration-test/.profile`. */
export async function mnemeDataFolder(ctx) {
    const userData = path.resolve((await ctx.app.main.runtime.paths).userData);
    const relative = path.relative(PROFILE_ROOT, userData);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
        throw new Error(`Refusing to touch a Mneme config outside the test profile: ${userData}`);
    }
    return path.join(userData, "data", "mneme");
}

export const tomlPath = (file) => JSON.stringify(file.replaceAll("\\", "/"));

/** An empty model folder inside the test profile, so Mneme of the test never reads a model of the user. */
function configText(dataFolder, roots) {
    const entries = roots.map(({ name, folder }) => `\n[[roots]]\nname = ${JSON.stringify(name)}\nfolder = ${tomlPath(folder)}\n`);
    return `[model]\npath = ${tomlPath(path.join(dataFolder, "test-models"))}\n${entries.join("")}`;
}

/**
 * Writes the test profile's `mneme.toml` (empty model folder, `roots`) before a start. Returns the paths and `restore()`,
 * which puts the previous file back; call it after Mneme stopped.
 */
export async function useTestConfig(ctx, roots = []) {
    const dataFolder = await mnemeDataFolder(ctx);
    const configFile = path.join(dataFolder, "mneme.toml");
    const previous = fs.existsSync(configFile) ? fs.readFileSync(configFile) : undefined;
    await writeFile(configFile, configText(dataFolder, roots));
    const restore = () => {
        if (previous) fs.writeFileSync(configFile, previous);
        else fs.rmSync(configFile, { force: true });
    };
    return { dataFolder, configFile, restore };
}

/** A new, empty fixture folder. */
export async function freshFolder(ctx, relative) {
    const folder = ctx.fixture(relative);
    await removeFolder(folder);
    await fs.promises.mkdir(folder, { recursive: true });
    return folder;
}

/** The retries wait for a stopped Mneme to release its database. */
export async function removeFolder(folder) {
    await fs.promises.rm(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}

export const writeFile = async (file, content) => {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(file, content);
};

/** The relative paths of every file and folder under `folder` (links are listed, not followed). */
export function listFolder(folder, base = folder) {
    if (!fs.existsSync(folder)) return [];
    return fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(folder, entry.name);
        const name = path.relative(base, full).replaceAll("\\", "/");
        return entry.isDirectory() ? [name, ...listFolder(full, base)] : [name];
    }).sort();
}

function logTail(dataFolder) {
    try {
        const lines = fs.readFileSync(path.join(dataFolder, "mneme.log"), "utf8").split("\n");
        return lines.filter((line) => /ERROR|error/u.test(line)).slice(-2).join(" | ");
    } catch {
        return "";
    }
}

/** An MCP client in the test host: the agent. */
export async function connectAgent() {
    const client = new Client({ name: "mneme-ui-test-agent", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${MNEME_PORT}/mcp`)));
    return client;
}

/** A tool call as an agent sees it: `{ ok, text, data }`; a refusal does not throw. */
export async function tool(client, name, args = {}) {
    try {
        const result = await client.callTool({ name, arguments: args });
        const text = (result.content ?? []).map((block) => block.text ?? "").join("\n");
        return { ok: !result.isError, text, data: result.structuredContent };
    } catch (error) {
        return { ok: false, text: String(error.message ?? error), data: undefined };
    }
}

export async function mustCall(client, name, args) {
    const result = await tool(client, name, args);
    if (!result.ok) throw new Error(`Mneme ${name} failed: ${result.text}`);
    return result;
}

/**
 * Runs `body` with Mneme enabled. `configRoots` are written into the test profile's `mneme.toml` before the start;
 * `addRoot(name, folder)` adds a root as an agent does. Afterwards the roots are removed, Mneme is disabled, and the
 * settings, the config file and the pages are restored.
 */
export async function withMneme(ctx, body, { configRoots = [] } = {}) {
    const { dataFolder, configFile, restore } = await useTestConfig(ctx, configRoots);
    const previousEnabled = await ctx.app.settings.get("mneme.enabled");
    const previousPort = await ctx.app.settings.get("mneme.port");
    const initialPageIds = new Set((await ctx.app.pages.all).map((page) => page.id));
    const addedRoots = configRoots.map((root) => root.name);
    let agent;
    try {
        await openConfigPage(ctx);
        // Without a model Persephone brings the config page to the front once, a moment after the connection. Let that
        // happen now (seen from another page), or it covers the page that the test opens next.
        const otherPageId = [...initialPageIds].find((id) => id !== CONFIG_PAGE_ID);
        if (otherPageId) await ctx.app.pages.showPage(otherPageId);
        try {
            await enableMneme(ctx);
        } catch (error) {
            throw new Error(`${error.message}; mneme.log: ${logTail(dataFolder)}`);
        }
        if (otherPageId) {
            await ctx.waitFor(
                async (activeContext) => (await activeContext.app.pages.activePage)?.id,
                (id) => id === CONFIG_PAGE_ID,
                { timeout: 15000, message: "the config page comes to the front" },
            );
        }
        agent = await connectAgent();
        await body({
            agent,
            configFile,
            dataFolder,
            addRoot: async (name, folder) => {
                addedRoots.push(name);
                await mustCall(agent, "add_root", { name, folder });
            },
        });
    } finally {
        await ctx.call("menus[0].close", [], { dialog: true }).catch(() => {});
        await ctx.call("dialogs[0].cancel", [], { dialog: true }).catch(() => {});
        if (agent) {
            for (const name of addedRoots) await tool(agent, "remove_root", { root: name });
            await agent.close().catch(() => {});
        }
        await closeOwnedPages(ctx, new Set([...initialPageIds, CONFIG_PAGE_ID]));
        await disableMneme(ctx).catch(() => {});
        await ctx.app.settings.set("mneme.enabled", false).catch(() => {});
        await ctx.app.settings.set("mneme.port", previousPort).catch(() => {});
        await ctx.app.settings.set("mneme.enabled", previousEnabled).catch(() => {});
        restore();
        await closeOwnedPages(ctx, initialPageIds);
    }
}

/** `withMneme` with one root made for one test under `ctx.fixture("<base>/<rootName>")`, removed after Mneme stopped. */
export async function withRoot(ctx, base, rootName, seed, body) {
    const folder = await freshFolder(ctx, `${base}/${rootName}/root`);
    try {
        await seed(folder);
        await withMneme(ctx, async (mneme) => {
            await mneme.addRoot(rootName, folder);
            await body({ ...mneme, folder });
        });
    } finally {
        await removeFolder(ctx.fixture(`${base}/${rootName}`)).catch(() => {});
    }
}

/** The user opens the Mneme Root page of `rootName` from the config page; returns its page id. */
export async function openRootPage(ctx, rootName) {
    await ctx.app.pages.showPage(CONFIG_PAGE_ID);
    await ctx.app.pages[CONFIG_PAGE_ID].editor.refresh();
    await ctx.waitFor(
        (activeContext) => activeContext.app.pages[CONFIG_PAGE_ID].editor.roots,
        (roots) => roots?.some((root) => root.name === rootName),
        { timeout: 30000 },
    );
    const before = new Set((await ctx.app.pages.all).map((page) => page.id));
    await ctx.app.window.screen.click(`text="${rootName}"`);
    const pageId = await findPageId(ctx, before, ROOT_EDITOR_ID);
    await ctx.waitFor(
        (activeContext) => activeContext.app.pages[pageId].editor.resolving,
        (resolving) => resolving === false,
        { timeout: 30000 },
    );
    return pageId;
}
