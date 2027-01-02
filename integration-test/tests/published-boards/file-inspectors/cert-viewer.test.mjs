import { test } from "../../../lib/context.mjs";
import { closePublishedSample, openPublishedSample, samePublishedRoot } from "../helpers.mjs";

const expectedCertificate = {
    validFrom: "2026-11-18 06:42:57 UTC",
    validUntil: "2036-11-15 06:42:57 UTC",
    sha1: "B4:30:D4:E3:63:30:A0:AC:65:9E:2C:2C:D8:A4:41:C1:83:D0:4D:71",
    sha256: "F7:78:67:3D:3B:44:35:33:B3:DA:19:B7:60:30:FC:E6:C7:93:72:AE:43:73:4D:7C:8A:20:F6:8D:02:D2:EA:26",
};

async function waitForReport(ctx, handle) {
    const editor = ctx.app.pages[handle.id].editor;
    ctx.expect(samePublishedRoot(await editor.boardRoot, handle.root)).toBe(true);
    await ctx.waitFor(`pages[${JSON.stringify(handle.id)}].editor.frameReady`, (ready) => ready === true);
    await ctx.waitFor(() => editor.evaluate("() => document.querySelector('#report').hidden"), (hidden) => hidden === false, { timeout: 10000 });
}

async function assertCertificate(ctx, handle) {
    await waitForReport(ctx, handle);
    const editor = ctx.app.pages[handle.id].editor;
    const state = await editor.evaluate("() => ({ view: document.querySelector('#view').innerText, title: document.querySelector('#title').innerText, hasList: !document.querySelector('#contents').hidden })");
    ctx.expect(state.hasList).toBe(false); // a single certificate needs no list
    ctx.expect(state.title).toBe("Sample Test Certificate");
    ctx.expect(state.view).toContain("CN=Sample Test Certificate");
    ctx.expect(state.view).toContain("O=Example Test");
    for (const text of Object.values(expectedCertificate)) ctx.expect(state.view).toContain(text);
}

export default [
    test("certificate viewer shows PEM identity, validity and fingerprints", async (ctx) => {
        const handle = await openPublishedSample(ctx, "cert-viewer", "cert-viewer/sample.pem");
        try {
            await assertCertificate(ctx, handle);
        } finally {
            await closePublishedSample(ctx, handle);
        }
    }, { requires: ["launch", "published-board-checkout"] }),

    test("certificate viewer reads the same certificate from DER", async (ctx) => {
        const handle = await openPublishedSample(ctx, "cert-viewer", "cert-viewer/sample.der");
        try {
            await assertCertificate(ctx, handle);
        } finally {
            await closePublishedSample(ctx, handle);
        }
    }, { requires: ["launch", "published-board-checkout"] }),

    // bundle.pem: a certificate like that of a website, a request, and a damaged certificate. All of it is invented.
    test("certificate viewer lists everything in a file and reads its addresses", async (ctx) => {
        const handle = await openPublishedSample(ctx, "cert-viewer", "cert-viewer/bundle.pem");
        try {
            await waitForReport(ctx, handle);
            const editor = ctx.app.pages[handle.id].editor;
            const rows = await editor.evaluate("() => [...document.querySelectorAll('#list .pk-list-item')].map((row) => row.innerText.trim())");
            ctx.expect(rows).toEqual(["shop.example.test", "BT-030 Request", "CERTIFICATE"]);
            const viewText = () => editor.evaluate("() => document.querySelector('#view').innerText");
            const certificate = await viewText();
            ctx.expect(certificate).toContain("http://crl.example.test/a.crl");
            ctx.expect(certificate).toContain("http://ocsp.example.test");
            ctx.expect(certificate).not.toContain("[object");

            await editor.click('#list .pk-list-item:has-text("BT-030 Request")');
            await ctx.waitFor(viewText, (text) => text.includes("RSA with SHA-256") && text.includes("request.bt030.invalid"));
        } finally {
            await closePublishedSample(ctx, handle);
        }
    }, { requires: ["launch", "published-board-checkout"] }),

    test("certificate viewer shows a visible error for a corrupt PEM file", async (ctx) => {
        const handle = await openPublishedSample(ctx, "cert-viewer", "cert-viewer/corrupt.pem");
        try {
            const editor = ctx.app.pages[handle.id].editor;
            ctx.expect(samePublishedRoot(await editor.boardRoot, handle.root)).toBe(true);
            await ctx.waitFor(() => editor.evaluate("() => document.querySelector('#message').dataset.tone"), (tone) => tone === "danger", { timeout: 10000 });
            const state = await editor.evaluate("() => ({ message: document.querySelector('#message').innerText, reportHidden: document.querySelector('#report').hidden })");
            ctx.expect(state.message).toContain("Could not inspect this file.");
            ctx.expect(state.reportHidden).toBe(true);
        } finally {
            await closePublishedSample(ctx, handle);
        }
    }, { requires: ["launch", "published-board-checkout"] }),
];
