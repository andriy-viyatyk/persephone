// Open in Windows Default App and Show in Folder launch external programs and stay uncovered.
import fs from "node:fs";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { fixtureBoard, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";
import { expectNoMarkersOnDisk, profileFolder, restartWithDiskCheck } from "../../helpers/profile-scan.mjs";
import { closeToasts } from "../../helpers/ui-parts.mjs";
import { activatePage, closeBrowserPage, closePage, fixturePage, openBrowserPage } from "../helpers.mjs";

const DOWNLOAD_LINE = "Persephone download fixture.\n";

function newestDownload(entries, filename) {
    return entries
        .filter((entry) => entry.filename === filename)
        .sort((left, right) => right.startTime - left.startTime)[0];
}

function expectedBody(bytes = DOWNLOAD_LINE.length) {
    return DOWNLOAD_LINE.repeat(Math.ceil(bytes / DOWNLOAD_LINE.length)).slice(0, bytes);
}

async function resetFixture(ctx, name) {
    const folder = ctx.fixture(`us-2081/${name}`);
    try {
        await ctx.app.fs.removeDir(folder, true);
    } catch {
        // A missing fixture directory is already clean.
    }
    // Finished entries from other tests would add their own row buttons to the popup.
    await ctx.app.downloads.clearCompleted();
}

async function waitForDownload(ctx, filename, status) {
    const entries = await ctx.waitFor(
        (activeContext) => activeContext.app.downloads.downloads,
        (downloads) => newestDownload(downloads, filename)?.status === status,
    );
    return newestDownload(entries, filename);
}

async function openDownloadsPopup(ctx, pageId) {
    await activatePage(ctx, pageId);
    await ctx.app.window.screen.click('[data-name="toolbar-downloads"]');
    await activatePage(ctx, pageId);
    const snapshot = await ctx.app.window.screen.snapshot({ root: '[data-name="downloads-list"]' });
    return snapshot;
}

async function closeDownloadsPopup(ctx, pageId) {
    try {
        await activatePage(ctx, pageId);
        const isOpen = await ctx.app.window.screen.evaluate(
            "() => Boolean(document.querySelector('[data-name=\"downloads-popup\"]'))",
        );
        if (isOpen) {
            await activatePage(ctx, pageId);
            await ctx.app.window.screen.pressKey("Escape");
        }
    } catch {
        // Cleanup must not hide the test's original result.
    }
}

async function readDownload(ctx, savePath) {
    // callText preserves an exact file string that a valid JSON string could otherwise parse.
    return ctx.callText("fs.read", [savePath]);
}

/** Starts a slow download and creates its target file, holding "OLD", before the transfer ends. */
async function startSlowDownloadOverExisting(ctx, name) {
    const folder = path.join(await profileFolder(ctx), "test-downloads");
    const target = path.join(folder, name);
    const second = path.join(folder, name.replace(/\.txt$/, " (1).txt"));
    removeTestFile(target);
    removeTestFile(second);
    await ctx.app.downloads.clearCompleted();
    const page = await openBrowserPage(ctx, fixturePage(ctx, "downloads", "index.html"));
    try {
        await page.editor.waitFor({ selector: "#download-slow" });
        await page.editor.evaluate(`() => {
            document.querySelector("#download-slow").href = "/download?name=${name}&bytes=65536&chunks=32&ms=100";
        }`);
        await page.editor.click("#download-slow");
        await waitForDownload(ctx, name, "downloading");
        fs.mkdirSync(folder, { recursive: true });
        fs.writeFileSync(target, "OLD", { encoding: "utf8", flag: "wx" });
    } catch (error) {
        await closeBrowserPage(ctx, page);
        throw error;
    }
    return { page, folder, target, second };
}

/** Removes a test's own target, whether it was left read-only, a folder or a file. */
function removeTestFile(file) {
    if (!fs.existsSync(file)) return;
    fs.chmodSync(file, 0o777);
    fs.rmSync(file, { recursive: true, force: true });
}

async function waitForSettledDownload(ctx, filename) {
    const entries = await ctx.waitFor(
        (activeContext) => activeContext.app.downloads.downloads,
        (downloads) => ["completed", "failed"].includes(newestDownload(downloads, filename)?.status),
        { timeout: 20000 },
    );
    return newestDownload(entries, filename);
}

export default [
    test("runner download results include MIME type and a redacted URL attachment", async (ctx) => {
        const page = await openBrowserPage(ctx, fixturePage(ctx, "downloads", "index.html"));
        try {
            await page.editor.waitFor({ selector: "#download-runner-metadata" });
            const pending = ctx.app.pages[page.id].editor.waitForDownload({ timeout: 10000 });
            await page.editor.click("#download-runner-metadata");
            const download = await pending;
            ctx.expect(download.mimeType).toBe("application/octet-stream");
            ctx.expect(download.url).toContain("token=%E2%80%A6");
            ctx.expect(download.url).not.toContain("secret-value");
            ctx.expect(download.url).not.toContain("private-fragment");
            ctx.expect(download.path.includes(`${path.sep}${path.join("downloads", "us2190-runner.txt")}`)).toBe(true);
            ctx.expect(await readDownload(ctx, download.path)).toBe(DOWNLOAD_LINE);
            const attachment = ctx._state.attachments.find((item) => item.suggestedFilename === download.suggestedFilename);
            ctx.expect(attachment.mimeType).toBe(download.mimeType);
            ctx.expect(attachment.url).toBe(download.url);
        } finally { await closeBrowserPage(ctx, page); }
    }),

    test("runner download results redact non-HTTP URLs", async (ctx) => {
        const page = await openBrowserPage(ctx, fixturePage(ctx, "downloads", "index.html"));
        try {
            await page.editor.waitFor({ selector: "#download-complete" });
            const pending = ctx.app.pages[page.id].editor.waitForDownload({ timeout: 10000 });
            await page.editor.evaluate(`() => {
                const link = document.createElement("a");
                const url = URL.createObjectURL(new Blob([${JSON.stringify(DOWNLOAD_LINE)}], { type: "text/plain" }));
                link.href = url;
                link.download = "us2190-blob.txt";
                link.click();
                setTimeout(() => URL.revokeObjectURL(url), 5000);
            }`);
            const download = await pending;
            ctx.expect(download.url).toBe("[redacted URL]");
            ctx.expect(download.mimeType).toContain("text/plain");
            ctx.expect(await readDownload(ctx, download.path)).toBe(DOWNLOAD_LINE);
            const attachment = ctx._state.attachments.find((item) => item.suggestedFilename === download.suggestedFilename);
            ctx.expect(attachment.url).toBe(download.url);
        } finally { await closeBrowserPage(ctx, page); }
    }),

    test("download completes into the test folder and Clear removes the manager entry", async (ctx) => {
        const filename = "us2081-complete.txt";
        await resetFixture(ctx, "complete");
        let page;
        try {
            page = await openBrowserPage(ctx, fixturePage(ctx, "downloads", "index.html"));
            await page.editor.waitFor({ selector: "#download-complete" });
            await page.editor.click("#download-complete");

            const entry = await waitForDownload(ctx, filename, "completed");
            ctx.expect(entry.filename).toBe(filename);
            ctx.expect(entry.totalBytes).toBe(DOWNLOAD_LINE.length);
            ctx.expect(entry.receivedBytes).toBe(DOWNLOAD_LINE.length);
            ctx.expect(entry.savePath.endsWith(path.join("test-downloads", filename))).toBe(true);
            ctx.expect(await readDownload(ctx, entry.savePath)).toBe(expectedBody());

            const snapshot = await openDownloadsPopup(ctx, page.id);
            ctx.expect(snapshot).toContain(filename);
            await activatePage(ctx, page.id);
            const popupSnapshot = await ctx.app.window.screen.snapshot();
            ctx.expect(popupSnapshot).toContain("Clear");
            await activatePage(ctx, page.id);
            await ctx.app.window.screen.click('[data-name="downloads-clear"]');
            const remaining = await ctx.waitFor(
                (activeContext) => activeContext.app.downloads.downloads,
                (downloads) => !newestDownload(downloads, filename),
            );
            ctx.expect(remaining.some((item) => item.filename === filename)).toBe(false);
        } finally {
            await closeDownloadsPopup(ctx, page?.id);
            await closeBrowserPage(ctx, page);
        }
    }),

    test("downloads popup shows slow progress and its Cancel button stops the download", async (ctx) => {
        const filename = "us2081-slow.txt";
        await resetFixture(ctx, "slow");
        let page;
        try {
            page = await openBrowserPage(ctx, fixturePage(ctx, "downloads", "index.html"));
            await page.editor.waitFor({ selector: "#download-slow" });
            await page.editor.click("#download-slow");

            const startingEntries = await ctx.waitFor(
                (activeContext) => activeContext.app.downloads.downloads,
                (downloads) => newestDownload(downloads, filename)?.status === "downloading",
            );
            const startingEntry = newestDownload(startingEntries, filename);
            const updatedEntries = await ctx.waitFor(
                (activeContext) => activeContext.app.downloads.downloads,
                (downloads) => {
                    const entry = newestDownload(downloads, filename);
                    return entry?.status === "downloading" && entry.receivedBytes > startingEntry.receivedBytes;
                },
            );
            const updatedEntry = newestDownload(updatedEntries, filename);
            ctx.expect(updatedEntry.receivedBytes > startingEntry.receivedBytes).toBe(true);

            const snapshot = await openDownloadsPopup(ctx, page.id);
            ctx.expect(snapshot).toContain(filename);
            ctx.expect(snapshot).toContain("Cancel");
            await activatePage(ctx, page.id);
            await activatePage(ctx, page.id);
            await ctx.app.window.screen.click('[data-name="downloads-cancel"]');

            const cancelled = await waitForDownload(ctx, filename, "cancelled");
            ctx.expect(cancelled.status).toBe("cancelled");
            await activatePage(ctx, page.id);
            await ctx.app.window.screen.click('[data-name="downloads-clear"]');
            const remaining = await ctx.waitFor(
                (activeContext) => activeContext.app.downloads.downloads,
                (downloads) => !newestDownload(downloads, filename),
            );
            ctx.expect(remaining.some((item) => item.filename === filename)).toBe(false);
        } finally {
            if (page) {
                try {
                    const entry = newestDownload(await ctx.app.downloads.downloads, filename);
                    if (entry?.status === "downloading") await ctx.app.downloads.cancelDownload(entry.id);
                } catch {
                    // Best-effort cancellation only for a still-active test download.
                }
            }
            await closeDownloadsPopup(ctx, page?.id);
            await closeBrowserPage(ctx, page);
        }
    }),

    test("Open in Persephone opens a completed text download with its content", async (ctx) => {
        const filename = "us2081-open.txt";
        await resetFixture(ctx, "open");
        let page;
        let openedPageId;
        try {
            page = await openBrowserPage(ctx, fixturePage(ctx, "downloads", "index.html"));
            const existingPages = new Set((await ctx.app.pages.all).map((item) => item.id));
            await page.editor.waitFor({ selector: "#download-open" });
            await page.editor.click("#download-open");

            const entry = await waitForDownload(ctx, filename, "completed");
            ctx.expect(entry.savePath.endsWith(path.join("test-downloads", filename))).toBe(true);
            ctx.expect(await readDownload(ctx, entry.savePath)).toBe(expectedBody());

            const snapshot = await openDownloadsPopup(ctx, page.id);
            ctx.expect(snapshot).toContain(filename);
            await activatePage(ctx, page.id);
            await ctx.app.window.screen.click('[data-name="downloads-open"]');
            const openedPages = await ctx.waitFor(
                (activeContext) => activeContext.app.pages.all,
                (pages) => pages.find((item) => !existingPages.has(item.id) && item.title === filename),
            );
            openedPageId = openedPages.find((item) => !existingPages.has(item.id) && item.title === filename)?.id;
            ctx.expect(openedPageId).toBeTruthy();
            // The page is in the list before its text is read.
            await ctx.waitFor(() => ctx.callText(`pages[${JSON.stringify(openedPageId)}].content`), (text) => text === expectedBody(),
                { message: "the page shows the downloaded text" });
        } finally {
            await closeDownloadsPopup(ctx, page?.id);
            if (openedPageId) {
                try { await closePage(ctx, openedPageId); } catch { /* cleanup must not replace the test result */ }
            }
            await closeBrowserPage(ctx, page);
        }
    }),

    test("a download claimed from an Incognito page opens a session-only board page", async (ctx) => {
        const marker = `us2443-claim-url-${Date.now()}`;
        const root = fixtureBoard(ctx, "download-claim");
        const known = new Set();
        let page;
        let boardPageId;
        try {
            await trustFixtureBoard(ctx, root);
            page = await openBrowserPage(ctx, fixturePage(ctx, "downloads", "index.html"), { incognito: true });
            await page.editor.waitFor({ selector: "#download-open" });
            for (const item of await ctx.app.pages.all) known.add(item.id);
            await page.editor.evaluate(`() => {
                document.querySelector("#download-open").href = "/download?name=us2443-claim.txt&m=${marker}";
            }`);
            await page.editor.click("#download-open");

            const pages = await ctx.waitFor((active) => active.app.pages.all,
                (items) => items.some((item) => !known.has(item.id)), { timeout: 15000 });
            boardPageId = pages.find((item) => !known.has(item.id)).id;
            await activatePage(ctx, boardPageId);
            ctx.expect((await ctx.app.pages[boardPageId].editor.boardRoot).endsWith("download-claim")).toBe(true);
            ctx.expect(await ctx.app.window.screen.evaluate(`() => Boolean(document.querySelector(
                '[data-name="page-tab"][data-page-id="${boardPageId}"] [data-name="tab-session-only"]'))`)).toBe(true);

            const folder = await profileFolder(ctx);
            const openedAt = Date.now();
            await ctx.waitFor(() => Date.now() - openedAt > 2000, Boolean);
            await expectNoMarkersOnDisk(ctx, folder, [marker]);
            await restartWithDiskCheck(ctx, folder, [marker]);
            await ctx.waitFor((active) => active.app.pages.all, (items) => items.length > 0);
            ctx.expect((await ctx.app.pages.all).some((item) => item.id === boardPageId)).toBe(false);
            await expectNoMarkersOnDisk(ctx, folder, [marker]);
        } finally {
            if (boardPageId) { try { await closePage(ctx, boardPageId); } catch { /* already gone after the restart */ } }
            await closeBrowserPage(ctx, page);
            await untrustBoard(ctx, root);
        }
    }, { requires: ["launch"] }),

    test("a failed save keeps the old file and the download, and Save again completes it", async (ctx) => {
        const name = "us2449-kept.txt";
        const { page, target, second } = await startSlowDownloadOverExisting(ctx, name);
        try {
            // Windows refuses to rename over a read-only file; elsewhere a folder blocks the name.
            if (process.platform === "win32") {
                fs.chmodSync(target, 0o444);
            } else {
                fs.rmSync(target);
                fs.mkdirSync(target);
            }

            const failed = await waitForSettledDownload(ctx, name);
            ctx.expect(failed.status).toBe("failed");
            if (process.platform === "win32") ctx.expect(fs.readFileSync(target, "utf8")).toBe("OLD");
            ctx.expect(failed.error).toContain("Failed to save download");
            ctx.expect(failed.error.includes(".part")).toBe(false);
            ctx.expect(failed.canSaveAgain).toBe(true);

            await ctx.app.downloads.clearCompleted();
            const kept = newestDownload(await ctx.app.downloads.downloads, name);
            ctx.expect(kept?.id).toBe(failed.id);

            await openDownloadsPopup(ctx, page.id);
            await activatePage(ctx, page.id);
            await ctx.app.window.screen.click('[data-name="downloads-save-again"]');

            const entries = await ctx.waitFor(
                (activeContext) => activeContext.app.downloads.downloads,
                (downloads) => downloads.find((item) => item.id === failed.id)?.status === "completed",
            );
            const completed = entries.find((item) => item.id === failed.id);
            ctx.expect(completed.savePath).toBe(second);
            ctx.expect(fs.readFileSync(second, "utf8")).toBe(expectedBody(65536));
            if (process.platform === "win32") ctx.expect(fs.readFileSync(target, "utf8")).toBe("OLD");
        } finally {
            try {
                const entry = (await ctx.app.downloads.downloads).find((item) => item.canSaveAgain);
                if (entry) await ctx.app.downloads.discardDownload(entry.id);
            } catch {
                // Best-effort discard of a kept test download.
            }
            removeTestFile(target);
            removeTestFile(second);
            await closeDownloadsPopup(ctx, page.id);
            await closeBrowserPage(ctx, page);
        }
    }),

    test("saving over an existing file replaces it", async (ctx) => {
        const name = "us2449-replace.txt";
        const { page, folder, target, second } = await startSlowDownloadOverExisting(ctx, name);
        try {
            const settled = await waitForSettledDownload(ctx, name);
            ctx.expect(settled.status).toBe("completed");
            ctx.expect(settled.savePath).toBe(target);
            ctx.expect(fs.readFileSync(target, "utf8")).toBe(expectedBody(65536));
            const partial = fs.readdirSync(folder).filter((file) => file.startsWith("us2449-replace") && file.endsWith(".part"));
            ctx.expect(partial.length).toBe(0);
        } finally {
            removeTestFile(target);
            removeTestFile(second);
            await closeBrowserPage(ctx, page);
        }
    }),

    test("a self-reload does not renew the free download", async (ctx) => {
        const name = "us2482-loop.txt";
        await resetFixture(ctx, "loop");
        const count = async () => (await ctx.app.downloads.downloads)
            .filter((entry) => entry.url.includes(`name=${name}`)).length;
        const settle = async () => {
            const from = Date.now();
            await ctx.waitFor(() => Date.now() - from > 1000, Boolean);
        };
        const clickWithoutGesture = (page) => page.editor.evaluate(`() => {
            const link = document.createElement("a");
            link.href = "/download?name=${name}";
            document.body.append(link);
            link.click();
        }`);
        let page;
        try {
            page = await openBrowserPage(ctx, `${fixturePage(ctx, "downloads", "reload-loop.html")}?name=${name}`);
            await ctx.waitFor((active) => active.app.pages[page.id].editor.title, (title) => title === "done", { timeout: 20000 });
            await settle();
            ctx.expect(await count()).toBe(1);

            await page.editor.reload();
            await clickWithoutGesture(page);
            await ctx.waitFor(count, (value) => value === 2);
            await clickWithoutGesture(page);
            await settle();
            ctx.expect(await count()).toBe(2);
        } finally {
            await closeToasts(ctx); // the blocked downloads are told in one, which lies over the toolbar
            await closeBrowserPage(ctx, page);
        }
    }),

    test("dismiss removes one row", async (ctx) => {
        const names = ["us2482-row-a.txt", "us2482-row-b.txt"];
        await resetFixture(ctx, "rows");
        const rows = async () => (await ctx.app.downloads.downloads).filter((entry) => names.includes(entry.filename.replace(/ \(\d+\)/, "")));
        let page;
        try {
            page = await openBrowserPage(ctx, fixturePage(ctx, "downloads", "index.html"));
            await page.editor.waitFor({ selector: "#download-slow" });
            for (const name of names) {
                await page.editor.evaluate(`() => {
                    document.querySelector("#download-slow").href = "/download?name=${name}&bytes=65536&chunks=64&ms=100";
                }`);
                await page.editor.click("#download-slow");
                const entry = await waitForDownload(ctx, name, "downloading");
                await ctx.app.downloads.cancelDownload(entry.id);
                await waitForDownload(ctx, name, "cancelled");
            }

            await openDownloadsPopup(ctx, page.id);
            await activatePage(ctx, page.id);
            await ctx.app.window.screen.click('[data-name="downloads-dismiss"]', { nth: 0 });
            await ctx.waitFor(rows, (value) => value.length < 2);
            const from = Date.now();
            await ctx.waitFor(() => Date.now() - from > 1000, Boolean);
            const left = await rows();
            ctx.expect(left.length).toBe(1);
            ctx.expect(left[0].status).toBe("cancelled");
        } finally {
            await closeDownloadsPopup(ctx, page?.id);
            await closeBrowserPage(ctx, page);
        }
    }),
];
