import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { test } from "../../../lib/context.mjs";
import { closePublishedSample, openPublishedSample, samePublishedRoot } from "../helpers.mjs";

function minimalImportPe() {
    const bytes = Buffer.alloc(0x600);
    const u16 = (offset, value) => bytes.writeUInt16LE(value, offset);
    const u32 = (offset, value) => bytes.writeUInt32LE(value, offset);
    const u64 = (offset, value) => bytes.writeBigUInt64LE(BigInt(value), offset);
    const ascii = (offset, value) => bytes.write(value, offset, "ascii");

    ascii(0, "MZ");
    u32(0x3c, 0x80);
    ascii(0x80, "PE\0\0");

    const coff = 0x84;
    u16(coff, 0x8664);
    u16(coff + 2, 2);
    u32(coff + 4, 1767225600); // 2026-01-01 00:00 UTC
    u16(coff + 16, 0xf0);
    u16(coff + 18, 0x0022);

    const optional = coff + 20;
    u16(optional, 0x20b);
    u32(optional + 4, 0x200);
    u32(optional + 16, 0x1000);
    u32(optional + 20, 0x1000);
    u64(optional + 24, 0x140000000n);
    u32(optional + 32, 0x1000);
    u32(optional + 36, 0x200);
    u32(optional + 56, 0x3000);
    u32(optional + 60, 0x200);
    u16(optional + 68, 3);
    u32(optional + 108, 16);
    u32(optional + 120, 0x2000);
    u32(optional + 124, 40);

    const sections = optional + 0xf0;
    ascii(sections, ".text");
    u32(sections + 8, 1);
    u32(sections + 12, 0x1000);
    u32(sections + 16, 0x200);
    u32(sections + 20, 0x200);
    u32(sections + 36, 0x60000020);

    const idata = sections + 40;
    ascii(idata, ".idata");
    u32(idata + 8, 0x80);
    u32(idata + 12, 0x2000);
    u32(idata + 16, 0x200);
    u32(idata + 20, 0x400);
    u32(idata + 36, 0xc0000040);

    // The first IMAGE_IMPORT_DESCRIPTOR maps the lookup table, DLL name, and hint/name through .idata.
    u32(0x400, 0x2040);
    u32(0x40c, 0x2060);
    u32(0x410, 0x2050);
    u64(0x440, 0x2070n);
    u64(0x450, 0x2070n);
    ascii(0x460, "KERNEL32.dll\0");
    u16(0x470, 0);
    ascii(0x472, "ExitProcess\0");
    // The second one imports a function by its number: 115 is WSAStartup.
    u32(0x414, 0x2080);
    u32(0x420, 0x20a0);
    u32(0x424, 0x2090);
    u64(0x480, 0x8000000000000073n);
    u64(0x490, 0x8000000000000073n);
    ascii(0x4a0, "WS2_32.dll\0");
    return bytes;
}

async function openPeSample(ctx) {
    const file = ctx.fixture("boards-samples/pe-viewer/minimal-import.exe");
    await writeFile(file, minimalImportPe());
    const handle = await openPublishedSample(ctx, "pe-viewer", "pe-viewer/minimal-import.exe");
    const editor = ctx.app.pages[handle.id].editor;
    ctx.expect(samePublishedRoot(await editor.boardRoot, handle.root)).toBe(true);
    await ctx.waitFor(`pages[${JSON.stringify(handle.id)}].editor.frameReady`, (ready) => ready === true);
    await ctx.waitFor(() => editor.evaluate("() => document.querySelector('#viewer').hidden"), (hidden) => hidden === false, { timeout: 10000 });
    return handle;
}

const contentOf = (editor) => editor.evaluate("() => document.querySelector('#part-content').innerText");

/** Selects a part in the list at the left and returns its text, once it has `text` in it. */
async function showPart(ctx, editor, part, text) {
    await editor.click(`#parts [data-name="${part}"]`);
    return ctx.waitFor(() => contentOf(editor), (content) => content.includes(text), { timeout: 10000 });
}

export default [
    test("PE viewer opens the sample and shows its machine headers", async (ctx) => {
        const handle = await openPeSample(ctx);
        try {
            const editor = ctx.app.pages[handle.id].editor;
            const kinds = await editor.evaluate("() => document.querySelector('#kinds').innerText");
            ctx.expect(kinds).toContain("PE32+");
            ctx.expect(kinds).toContain("x64");
            const headers = await showPart(ctx, editor, "headers", "Machine");
            ctx.expect(headers).toContain("x64 (AMD64)");
            ctx.expect(headers).toContain("Optional header");
        } finally {
            await closePublishedSample(ctx, handle);
        }
    }, { requires: ["launch", "published-board-checkout"] }),

    // The import hash is that of pefile 2024.8.26 for the same bytes.
    test("PE viewer shows when the sample was compiled, and its hashes", async (ctx) => {
        const handle = await openPeSample(ctx);
        try {
            const editor = ctx.app.pages[handle.id].editor;
            const sha256 = createHash("sha256").update(minimalImportPe()).digest("hex");
            const overview = await ctx.waitFor(() => contentOf(editor), (content) => content.includes(sha256), { timeout: 10000 });
            ctx.expect(overview).toContain("Jan 1, 2026");
            ctx.expect(overview).toContain("60815f7d8cbc45b76fd9da8831006224");
        } finally {
            await closePublishedSample(ctx, handle);
        }
    }, { requires: ["launch", "published-board-checkout"] }),

    test("PE viewer lists both sample sections", async (ctx) => {
        const handle = await openPeSample(ctx);
        try {
            const editor = ctx.app.pages[handle.id].editor;
            const sections = await showPart(ctx, editor, "sections", ".idata");
            ctx.expect(sections).toContain(".text");
        } finally {
            await closePublishedSample(ctx, handle);
        }
    }, { requires: ["launch", "published-board-checkout"] }),

    test("PE viewer renders the sample import libraries, also a function imported by its number", async (ctx) => {
        const handle = await openPeSample(ctx);
        try {
            const editor = ctx.app.pages[handle.id].editor;
            await showPart(ctx, editor, "imports", "KERNEL32.dll");
            ctx.expect(await editor.evaluate("() => document.querySelector('#part-summary').innerText")).toBe("2 libraries, 2 imported symbols");
            await editor.click("#part-tools [data-name=tree-expanded]");
            const imports = await ctx.waitFor(() => contentOf(editor), (content) => content.includes("ExitProcess"), { timeout: 10000 });
            ctx.expect(imports).toContain("WS2_32.dll");
            ctx.expect(imports).toContain("WSAStartup");
        } finally {
            await closePublishedSample(ctx, handle);
        }
    }, { requires: ["launch", "published-board-checkout"] }),

    test("PE viewer displays a visible parse error for a corrupt executable", async (ctx) => {
        const handle = await openPublishedSample(ctx, "pe-viewer", "pe-viewer/corrupt.exe");
        try {
            const editor = ctx.app.pages[handle.id].editor;
            ctx.expect(samePublishedRoot(await editor.boardRoot, handle.root)).toBe(true);
            await ctx.waitFor(() => editor.evaluate("() => document.querySelector('#message').dataset.tone"), (tone) => tone === "danger", { timeout: 10000 });
            const state = await editor.evaluate("() => ({ text: document.querySelector('#message').innerText.trim(), isViewerHidden: document.querySelector('#viewer').hidden })");
            ctx.expect(state.text.startsWith("Could not open this file.")).toBe(true);
            ctx.expect(state.isViewerHidden).toBe(true);
        } finally {
            await closePublishedSample(ctx, handle);
        }
    }, { requires: ["launch", "published-board-checkout"] }),
];
