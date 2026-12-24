import fs from "node:fs";
import path from "node:path";
import iconv from "iconv-lite";
import { isWindows } from "../../../../src/shared/platform.ts";
import { test } from "../../../lib/context.mjs";
import { dialogText, moveToTrashLabel } from "../../helpers/sidebar-helpers.mjs";
import {
    connectAgent, findTreeRowRef, freshFolder, listFolder, mustCall, openRootPage, removeFolder, tool, withMneme,
    writeFile,
} from "./helpers.mjs";

// EPIC-273: Mneme keeps documents safe. "The agent" is an MCP client of the test host; "the user" works in the app.

const UKRAINIAN_TEXT = [
    "# Нотатки про сад",
    "",
    "Сьогодні ми посадили яблуні та груші біля паркану. Погода була тепла, земля волога і пухка.",
    "Завтра треба полити молоді деревця та перевірити, чи не пошкодили їх птахи.",
    "",
    "Наприкінці тижня запланована обрізка старих гілок і прибирання листя. Мітка: word.",
    "",
].join("\n");
const ADDED_LINE = "Дописаний рядок: сусіди принесли саджанці вишні.\n";

/** A root made for one test, removed after Mneme stopped. */
async function withRoot(ctx, rootName, seed, body) {
    const folder = await freshFolder(ctx, `e273/${rootName}/root`);
    try {
        await seed(folder);
        await withMneme(ctx, async (mneme) => {
            await mneme.addRoot(rootName, folder);
            await body({ ...mneme, folder });
        });
    } finally {
        await removeFolder(ctx.fixture(`e273/${rootName}`)).catch(() => {});
    }
}

async function parallelEdits(ctx) {
    const rootName = "e273-parallel";
    const numbers = Array.from({ length: 12 }, (_, index) => String(index + 1).padStart(2, "0"));
    // The filler widens the time between reading and writing the file.
    const filler = "A line of filler text that no edit touches.\n".repeat(4000);
    const documents = ["one", "two", "three", "four"];
    const content = `${numbers.map((n) => `marker-${n}: old`).join("\n")}\n\n${filler}`;

    await withRoot(ctx, rootName, async (folder) => {
        for (const name of documents) await writeFile(path.join(folder, "notes", `${name}.md`), content);
    }, async ({ agent, folder }) => {
        const second = await connectAgent();
        try {
            const failed = [];
            const lost = [];
            for (const name of documents) {
                const spellings = [
                    `${rootName}/notes/${name}.md`,
                    isWindows ? `${rootName}\\notes\\${name}.md` : `${rootName}/notes/${name}.md`,
                    isWindows ? `${rootName}/NOTES/${name.toUpperCase()}.MD` : `${rootName}/notes/${name}.md`,
                ];
                const answers = await Promise.all(numbers.map((n, index) => tool(index % 2 ? second : agent, "edit", {
                    path: spellings[index % spellings.length],
                    old_string: `marker-${n}: old`,
                    new_string: `marker-${n}: new`,
                })));
                answers.forEach((answer, index) => {
                    if (!answer.ok) failed.push(`${name} marker-${numbers[index]}: ${answer.text}`);
                });
                const onDisk = fs.readFileSync(path.join(folder, "notes", `${name}.md`), "utf8");
                lost.push(...numbers.filter((n) => !onDisk.includes(`marker-${n}: new`)).map((n) => `${name} ${n}`));
            }
            ctx.expect({ lost, failed }).toEqual({ lost: [], failed: [] });
        } finally {
            await second.close().catch(() => {});
        }
    });
}

/** The agent's edit of an ASCII word in a document that is not UTF-8 is refused and changes no byte. */
async function editOfOtherEncoding(ctx, rootName, bytes) {
    await withRoot(ctx, rootName, (folder) => writeFile(path.join(folder, "garden.md"), bytes), async ({ agent, folder }) => {
        const answer = await tool(agent, "edit", { path: `${rootName}/garden.md`, old_string: "word", new_string: "term" });
        const unchanged = fs.readFileSync(path.join(folder, "garden.md")).equals(bytes);
        ctx.expect({ accepted: answer.ok, unchanged }).toEqual({ accepted: false, unchanged: true });
        ctx.expect(answer.text).toMatch(/utf-?8|encod|binary/iu);
    });
}

/** The user opens the document from the Mneme tree, adds a line and saves. */
async function userSaves(ctx, rootName, encode) {
    const bytes = encode(UKRAINIAN_TEXT);
    await withRoot(ctx, rootName, (folder) => writeFile(path.join(folder, "garden.md"), bytes), async ({ folder }) => {
        const file = path.join(folder, "garden.md");
        const pageId = await openRootPage(ctx, rootName);
        await ctx.app.window.screen.click({ ref: await findTreeRowRef(ctx, "garden.md") });
        await ctx.waitFor(
            (activeContext) => activeContext.app.pages.all,
            (pages) => pages.some((page) => page.id === pageId && page.title.includes("garden.md")),
            { timeout: 15000 },
        );
        const content = () => ctx.callText(`pages[${JSON.stringify(pageId)}].content`, undefined, { maxLength: 100000 });
        const shown = await ctx.waitFor(content, (text) => text.length > 0);
        ctx.expect(shown).toBe(UKRAINIAN_TEXT);

        await ctx.app.pages[pageId].editorSwitches.switchTo("monaco");
        await ctx.app.window.screen.click('[data-name="page-editor"]');
        await ctx.app.window.screen.pressKey("Control+End");
        await ctx.app.pages[pageId].editor.replaceSelection(ADDED_LINE);
        await ctx.waitFor(content, (text) => text === UKRAINIAN_TEXT + ADDED_LINE);
        await ctx.call("window.screen.pressKey", ["Control+S"], { dialog: true });
        await ctx.waitFor(
            async () => !fs.readFileSync(file).equals(bytes),
            Boolean,
            { timeout: 15000, message: "the saved document did not change on disk" },
        );
        // A write that is not atomic can be seen half done; wait for the expected bytes, then report the last ones.
        const expected = encode(UKRAINIAN_TEXT + ADDED_LINE);
        await ctx.waitFor(async () => fs.readFileSync(file).equals(expected), Boolean, { timeout: 5000 }).catch(() => {});
        const written = fs.readFileSync(file);
        ctx.expect(written.toString("base64")).toBe(expected.toString("base64"));
    });
}

const windows1251 = (text) => iconv.encode(text, "windows-1251");
const utf16le = (text) => Buffer.concat([Buffer.from([0xff, 0xfe]), iconv.encode(text, "utf16le")]);

async function deleteOnlyRootName(ctx) {
    const rootName = "e273-bare-root";
    const files = [".git/config", "a.md", "sub/b.md", "sub/picture.bin"];
    await withRoot(ctx, rootName, async (folder) => {
        for (const file of files) await writeFile(path.join(folder, file), `content of ${file}\n`);
    }, async ({ agent, folder }) => {
        // The destructive calls below only ever run on the folder this test made.
        const listed = (await mustCall(agent, "list_roots", {})).data.roots.find((root) => root.name === rootName);
        ctx.expect(path.resolve(listed.folder)).toBe(path.resolve(ctx.fixture(`e273/${rootName}/root`)));
        const missing = () => files.filter((file) => !fs.existsSync(path.join(folder, file)));

        const renamed = await tool(agent, "rename", { from: rootName, to: `${rootName}/moved` });
        const written = await tool(agent, "write", { path: rootName, content: "replaced" });
        ctx.expect({ renamed: renamed.ok, written: written.ok, missing: missing() })
            .toEqual({ renamed: false, written: false, missing: [] });

        const deletes = [];
        for (const address of [rootName, `${rootName}/`, `${rootName}//`]) {
            const answer = await tool(agent, "delete", { path: address });
            deletes.push({
                address,
                accepted: answer.ok,
                namesRemoveRoot: answer.text.includes("remove_root"),
                missing: missing(),
            });
        }
        ctx.expect(deletes).toEqual([rootName, `${rootName}/`, `${rootName}//`].map((address) => ({
            address, accepted: false, namesRemoveRoot: true, missing: [],
        })));
    });
}

async function pathsThatLeaveTheRoot(ctx) {
    const rootName = "e273-escape";
    const outside = await freshFolder(ctx, `e273/${rootName}-outside`);
    let link;
    try {
        await writeFile(path.join(outside, "keep.txt"), "outside\n");
        await withRoot(ctx, rootName, async (folder) => {
            await writeFile(path.join(folder, "notes", "move.md"), "# Stays in the root\n");
            link = path.join(folder, "link");
            fs.symlinkSync(outside, link, "junction");
        }, async ({ agent, folder }) => {
            const accepted = [];
            // Where code that takes the drive would put the absolute form: outside the fixtures.
            let stray;
            const attempt = async (label, name, args) => {
                const answer = await tool(agent, name, args);
                if (answer.ok) accepted.push(label);
                return answer.ok;
            };

            if (isWindows) {
                // A drive-relative path is resolved against Mneme's working folder, which is the app's. Spelled from
                // there it names the outside folder, so even code that accepts it writes only inside the fixtures.
                const cwd = await ctx.script("return process.cwd();");
                const relative = path.relative(cwd, outside);
                ctx.expect(path.isAbsolute(relative) || relative.startsWith("..")).toBe(false);
                const drive = path.parse(cwd).root.slice(0, 2);
                stray = path.join(cwd, outside.slice(path.parse(outside).root.length), "new.md");
                ctx.expect(fs.existsSync(stray)).toBe(false);
                const wrote = await attempt("write <root>/<drive>:<relative folder>", "write", {
                    path: `${rootName}/${drive}${relative.replaceAll("\\", "/")}/new.md`, content: "escaped",
                });
                // Code that takes the drive would put the absolute form in an unrelated place. An error answer is not
                // enough (the file can be written before the call fails): send it only when nothing was created.
                if (!wrote && !fs.existsSync(path.join(outside, "new.md"))) {
                    await attempt("write <root>/<absolute folder>", "write", {
                        path: `${rootName}/${outside.replaceAll("\\", "/")}/new.md`, content: "escaped",
                    });
                }
            }
            await attempt("write through junction", "write", { path: `${rootName}/link/written.md`, content: "escaped" });
            await attempt("mkdir through junction", "mkdir", { path: `${rootName}/link/folder` });
            await attempt("upload through junction", "upload", {
                path: `${rootName}/link/uploaded.bin`, contentBase64: Buffer.from("escaped").toString("base64"),
            });
            await attempt("rename through junction", "rename", {
                from: `${rootName}/notes/move.md`, to: `${rootName}/link/moved.md`,
            });
            if (isWindows) {
                await attempt("write .MNEME", "write", { path: `${rootName}/.MNEME/x.md`, content: "index folder" });
            }

            ctx.expect({ accepted, outside: listFolder(outside), inIndexFolder: fs.existsSync(path.join(folder, ".mneme", "x.md")) })
                .toEqual({ accepted: [], outside: ["keep.txt"], inIndexFolder: false });
            if (stray) ctx.expect(fs.existsSync(stray)).toBe(false);
        });
    } finally {
        // The junction itself goes first, never through it (withRoot removes the root folder after this unlink too).
        if (link && fs.existsSync(link)) fs.unlinkSync(link);
        await removeFolder(outside).catch(() => {});
    }
}

async function crlfEdit(ctx) {
    const rootName = "e273-crlf";
    const lines = ["# Title", "first item", "second item", "last item", ""];
    await withRoot(ctx, rootName, (folder) => writeFile(path.join(folder, "list.md"), lines.join("\r\n")), async ({ agent, folder }) => {
        const address = `${rootName}/list.md`;
        const read = await mustCall(agent, "read", { path: address, offset: 2, limit: 2 });
        const taken = read.data.content;
        ctx.expect(taken.replaceAll("\r", "")).toBe("first item\nsecond item");

        const answer = await tool(agent, "edit", {
            path: address, old_string: taken, new_string: "first item\nan added item\nsecond item",
        });
        ctx.expect({ ok: answer.ok, text: answer.ok ? "" : answer.text }).toEqual({ ok: true, text: "" });
        ctx.expect(fs.readFileSync(path.join(folder, "list.md"), "utf8"))
            .toBe(["# Title", "first item", "an added item", "second item", "last item", ""].join("\r\n"));
    });
}

/** The user deletes a row of the Mneme tree; the question must name the bin. */
async function deleteRow(ctx, name) {
    await ctx.call("window.screen.click", [{ ref: await findTreeRowRef(ctx, name) }, { button: "right" }], { dialog: true });
    await ctx.call("menus[0].click", ["delete"], { dialog: true });
    const question = await ctx.waitFor(() => dialogText(ctx), (text) => text.includes(name));
    ctx.expect(question).toContain(isWindows ? "to the Recycle Bin?" : "to Trash?");
    await ctx.call("window.screen.click", [`text=${JSON.stringify(moveToTrashLabel)}`], { dialog: true });
    await ctx.waitFor(() => dialogText(ctx), (text) => text === "");
}

async function treeDeleteMovesToTrash(ctx) {
    const rootName = "e273-trash";
    const stamp = Date.now();
    const documentName = `e273-doc-${stamp}.md`;
    const folderName = `e273-folder-${stamp}`;
    const trash = path.join(path.resolve((await ctx.app.main.runtime.paths).userData), "test-trash");
    const trashed = (name) => (fs.existsSync(trash) ? fs.readdirSync(trash) : [])
        .filter((entry) => entry.endsWith(`-${name}`))
        .map((entry) => path.join(trash, entry));

    await withRoot(ctx, rootName, async (folder) => {
        await writeFile(path.join(folder, documentName), "# Deleted by the user\n");
        await writeFile(path.join(folder, folderName, "inner.md"), "# Inside the deleted folder\n");
    }, async ({ folder }) => {
        await openRootPage(ctx, rootName);
        try {
            await deleteRow(ctx, documentName);
            await ctx.waitFor(async () => !fs.existsSync(path.join(folder, documentName)), Boolean);
            await ctx.waitFor(async () => trashed(documentName).length, (count) => count === 1,
                { message: "the document is in the trash" });
            ctx.expect(fs.readFileSync(trashed(documentName)[0], "utf8")).toBe("# Deleted by the user\n");

            await deleteRow(ctx, folderName);
            await ctx.waitFor(async () => !fs.existsSync(path.join(folder, folderName)), Boolean);
            await ctx.waitFor(async () => trashed(folderName).length, (count) => count === 1,
                { message: "the folder is in the trash" });
            ctx.expect(fs.readFileSync(path.join(trashed(folderName)[0], "inner.md"), "utf8"))
                .toBe("# Inside the deleted folder\n");
        } finally {
            for (const entry of [...trashed(documentName), ...trashed(folderName)]) await removeFolder(entry);
        }
    });
}

const mnemeTest = (name, run) => test(name, run, { requires: ["mneme"] });

export default [
    mnemeTest("Mneme keeps every one of parallel edits of a document", parallelEdits),
    mnemeTest("Mneme refuses an edit of a windows-1251 document", (ctx) =>
        editOfOtherEncoding(ctx, "e273-edit-1251", windows1251(UKRAINIAN_TEXT))),
    mnemeTest("Mneme refuses an edit of a UTF-16 document with a reason", (ctx) =>
        editOfOtherEncoding(ctx, "e273-edit-utf16", utf16le(UKRAINIAN_TEXT))),
    mnemeTest("Mneme document in windows-1251 is shown and saved in its encoding", (ctx) =>
        userSaves(ctx, "e273-save-1251", windows1251)),
    mnemeTest("Mneme document in UTF-16 is shown and saved in its encoding", (ctx) =>
        userSaves(ctx, "e273-save-utf16", utf16le)),
    mnemeTest("Mneme tools never delete, rename or write a whole root", deleteOnlyRootName),
    mnemeTest("Mneme paths never leave their root", pathsThatLeaveTheRoot),
    mnemeTest("Mneme edits several lines of a CRLF document", crlfEdit),
    mnemeTest("Mneme tree delete moves a document and a folder to the trash", treeDeleteMovesToTrash),
];
