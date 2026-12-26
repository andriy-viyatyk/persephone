// Frames in a snapshot (US-2661): their content, numbers, masking, root and the hint.
import { createServer } from "node:http";
import { test } from "../../../../lib/context.mjs";
import { closeBrowserPage, openBrowserPage } from "../../helpers.mjs";

/** The busy frames share the renderer of `localhost` with later tests, so one loop runs and ends after the snapshot. */
const BUSY_MS = 6_000;
const FRAME_STYLE = "width:420px;height:260px;border:10px solid #000;padding:5px";
const PDF = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj "
    + "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>";

const frame = (title, src, extra = "") => `<iframe title="${title}" src="${src}" style="${FRAME_STYLE}" ${extra}></iframe>`;
const button = (name) => `<button onclick="this.textContent='${name} clicked'">${name} button</button>`;
const secretFields = (name) => `<input type="password" aria-label="${name} password" value="pw-secret-${name}">
<input autocomplete="current-password" aria-label="${name} shown" value="shown-secret-${name}">
<input aria-label="${name} plain" value="plain-value-${name}">`;

/** Pages of one loopback server: `top` is the site of the page (127.0.0.1), `cross` another site (localhost). */
const PAGES = {
    "/same": () => `${frame("Same", "/same-child")}
<iframe role="region" aria-label="Region frame" srcdoc="<button>Region button</button>"></iframe>`,
    "/same-child": () => `${button("Same")}<input aria-label="Same field">
<iframe title="Inner doc" srcdoc="<button>Srcdoc button</button>"></iframe>`,
    "/nested": ({ cross }) => `<button>Top button</button>${frame("Outer same", "/mid")}${frame("Cross", `${cross}/nest`)}`,
    "/mid": ({ cross }) => `<button>Mid button</button>${frame("Mid cross", `${cross}/leaf?n=midcross`)}${frame("Mid same", "/leaf?n=midsame")}`,
    "/nest": ({ top }) => `${button("cross")}${frame("Cross same", "/leaf?n=crosssame")}${frame("Cross back", `${top}/leaf?n=crossback`)}`,
    "/leaf": (_sites, url) => button(url.searchParams.get("n")),
    "/secrets": ({ cross }) => `<h2>Copy shown-secret-same</h2><h2>Copy shown-secret-cross</h2>
${frame("Same secrets", "/secret-child?n=same")}${frame("Cross secrets", `${cross}/secret-child?n=cross`)}`,
    "/secret-child": (_sites, url) => secretFields(url.searchParams.get("n")),
    "/unread": ({ cross, refused }) => `<button>Unread top</button>
<script>window.loaded = []; addEventListener("message", () => { window.blocked = true; });</script>
${frame("Refused", refused, "onload=\"loaded.push(title)\"")}${frame("Never", "/never")}${frame("Doc", "/doc.pdf", "onload=\"loaded.push(title)\"")}
${[1, 2, 3].map((index) => frame(`Busy ${index}`, `${cross}/block`, "onload=\"loaded.push(title)\"")).join("")}`,
    "/block": () => `<button>Blocked button</button><script>addEventListener("message", () => {
    parent.postMessage("blocked", "*");
    setTimeout(() => { const end = Date.now() + ${BUSY_MS}; while (Date.now() < end) {} }, 50);
})</script>`,
    "/root": ({ cross }) => `<ul aria-label="Fruit"><li>Apple</li></ul><button>Outside button</button>
${frame("Same", "/root-child")}${frame("Cross", `${cross}/root-cross`)}`,
    "/root-cross": () => `<button>Cross outside</button>${frame("Deep", "/root-child")}`,
    "/root-child": () => `<button>Child outside</button><section aria-label="Box"><button>Boxed button</button></section>`,
    "/numbers": ({ cross }) => `<button>Top button</button>
${frame("First", `${cross}/leaf?n=first`, "id=\"first\"")}${frame("Second", `${cross}/leaf?n=second`, "id=\"second\"")}`,
    "/hint": () => `<main><ul>${Array.from({ length: 80 }, (_, index) => `<li><button>Item number ${index}</button></li>`).join("")}</ul></main>`,
};

async function freePort() {
    const server = createServer();
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    await new Promise((resolve) => server.close(resolve));
    return port;
}

async function withSite(ctx, path, run) {
    const sites = { refused: `http://127.0.0.1:${await freePort()}/` };
    const handle = (request, response) => {
        const url = new URL(request.url, "http://127.0.0.1");
        if (url.pathname === "/never") return;
        if (url.pathname === "/doc.pdf") {
            response.writeHead(200, { "content-type": "application/pdf" });
            response.end(PDF);
            return;
        }
        const page = PAGES[url.pathname];
        response.writeHead(page ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
        response.end(`<!doctype html><title>frames</title><body>${page ? page(sites, url) : "missing"}`);
    };
    const server = createServer(handle);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    // `localhost` may resolve to ::1.
    const second = createServer(handle);
    await new Promise((resolve) => { second.once("error", resolve); second.listen(port, "::1", resolve); });
    sites.top = `http://127.0.0.1:${port}`;
    sites.cross = `http://localhost:${port}`;
    let page;
    try {
        page = await openBrowserPage(ctx, `${sites.top}${path}`);
        await run(page);
    } finally {
        await closeBrowserPage(ctx, page);
        for (const each of [server, second]) {
            each.closeAllConnections();
            each.close();
        }
    }
}

/** Snapshot until every text is in it: cross-site frames load after the page. */
function snapshotWith(ctx, page, texts, options) {
    return ctx.waitFor(
        (active) => active.app.pages[page.id].editor.snapshot(options),
        (snapshot) => texts.every((text) => snapshot.includes(text)),
        { timeout: 10000 },
    );
}

/** The line of a button, as its indentation, frame prefix and ref. */
function buttonLine(snapshot, name) {
    const match = new RegExp(`^( *)- button "${name}" \\[ref=((f\\d+-)?e\\d+)\\]`, "m").exec(snapshot);
    if (!match) return { indent: -1, prefix: "missing", ref: "missing" };
    return { indent: match[1].length, prefix: match[3] ?? "", ref: match[2] };
}

const lineOf = (snapshot, text) => snapshot.split("\n").find((line) => line.includes(text)) ?? "";

export default [
    test("a same-origin frame's content is below its frame line and its refs click and type", async (ctx) => {
        await withSite(ctx, "/same", async (page) => {
            const snapshot = await snapshotWith(ctx, page, ["Same button", "Srcdoc button", "Region button"]);
            ctx.expect(snapshot).toMatch(/^- Iframe "Same" \[ref=e\d+\]\n {2}- button "Same button" \[ref=e\d+\]/m);
            ctx.expect(snapshot).toMatch(/^ {2}- Iframe "Inner doc" \[ref=e\d+\]\n {4}- button "Srcdoc button" \[ref=e\d+\]/m);
            // A frame element with an author role.
            ctx.expect(snapshot).toMatch(/^- region "Region frame" \[ref=e\d+\]\n {2}- button "Region button" \[ref=e\d+\]/m);
            const interactive = await page.editor.snapshot({ interactive: true });
            ctx.expect(interactive).toMatch(/^- region "Region frame" \[ref=e\d+\]\n {2}- button "Region button" \[ref=e\d+\]/m);

            const field = /textbox "Same field" \[ref=(e\d+)\]/.exec(snapshot)?.[1];
            await page.editor.click({ ref: buttonLine(snapshot, "Same button").ref });
            await page.editor.type({ ref: field }, "typed text");
            const state = await page.editor.evaluate(`(() => { const d = document.querySelector('iframe').contentDocument;
                return [d.querySelector('button').textContent, d.querySelector('input').value]; })()`);
            ctx.expect(state).toEqual(["Same clicked", "typed text"]);
        });
    }),

    test("frames nested across sites are each below their own frame line", async (ctx) => {
        await withSite(ctx, "/nested", async (page) => {
            const names = ["Top button", "Mid button", "midcross button", "midsame button",
                "cross button", "crosssame button", "crossback button"];
            const snapshot = await snapshotWith(ctx, page, names);
            const lines = Object.fromEntries(names.map((name) => [name, buttonLine(snapshot, name)]));
            ctx.expect(names.map((name) => [name, lines[name].indent])).toEqual([
                ["Top button", 0], ["Mid button", 2], ["midcross button", 4], ["midsame button", 4],
                ["cross button", 2], ["crosssame button", 4], ["crossback button", 4],
            ]);
            for (const name of ["Top button", "Mid button", "midsame button"]) ctx.expect([name, lines[name].prefix]).toEqual([name, ""]);
            const { prefix: midcross } = lines["midcross button"];
            const { prefix: cross } = lines["cross button"];
            const { prefix: back } = lines["crossback button"];
            ctx.expect(midcross).toMatch(/^f\d+-$/);
            ctx.expect(cross).toMatch(/^f\d+-$/);
            ctx.expect(back).toMatch(/^f\d+-$/);
            ctx.expect(new Set([midcross, cross, back]).size).toBe(3);
            ctx.expect(lines["crosssame button"].prefix).toBe(cross);

            await page.editor.click({ ref: lines["midcross button"].ref });
            await snapshotWith(ctx, page, ["midcross clicked"]);
        });
    }),

    test("a password in a frame is masked, also with values false", async (ctx) => {
        await withSite(ctx, "/secrets", async (page) => {
            const secrets = ["pw-secret-same", "shown-secret-same", "pw-secret-cross", "shown-secret-cross"];
            const fields = ["same password", "same shown", "cross password", "cross shown"];
            const snapshot = await snapshotWith(ctx, page, [...fields, "same plain", "cross plain"]);
            ctx.expect(secrets.filter((secret) => snapshot.includes(secret))).toEqual([]);
            ctx.expect(snapshot).toContain("plain-value-same");
            ctx.expect(snapshot).toContain("plain-value-cross");
            const hidden = await page.editor.snapshot({ values: false });
            ctx.expect([...secrets, "plain-value-same", "plain-value-cross"].filter((value) => hidden.includes(value))).toEqual([]);
            ctx.expect(fields.filter((name) => !hidden.includes(`textbox "${name}"`))).toEqual([]);
        });
    }),

    test("a frame that cannot be read is named", async (ctx) => {
        await withSite(ctx, "/unread", async (page) => {
            // Every frame but the unanswered one has loaded (a refused connection takes about two seconds on Windows).
            const state = (expression) => ctx.waitFor(
                (active) => active.app.pages[page.id].editor.evaluate(expression),
                (value) => value === true,
                { timeout: 10000 },
            );
            await state("window.loaded.length === 5");
            // The three busy frames share one process.
            await page.editor.evaluate("(document.querySelector('iframe[title=\"Busy 1\"]').contentWindow.postMessage('block', '*'), true)");
            await state("window.blocked === true");
            // The busy loop starts shortly after the message.
            await page.editor.waitFor({ time: 1 });
            const started = Date.now();
            const snapshot = await page.editor.snapshot();
            const elapsed = Date.now() - started;
            ctx.expect(lineOf(snapshot, 'Iframe "Refused"')).toContain("[content not shown: the frame failed to load]");
            ctx.expect(lineOf(snapshot, 'Iframe "Never"')).toContain("[content not shown: the frame is still loading]");
            ctx.expect(lineOf(snapshot, 'Iframe "Doc"')).toContain("[content not shown: PDF viewer]");
            for (const index of [1, 2, 3]) {
                ctx.expect(lineOf(snapshot, `Iframe "Busy ${index}"`)).toContain("[content not shown: the frame did not answer within 1.5 s]");
            }
            ctx.expect(elapsed).toBeLessThan(3000);
        });
    }),

    test("snapshot root takes an object locator and a ref inside a frame", async (ctx) => {
        await withSite(ctx, "/root", async (page) => {
            const snapshot = await snapshotWith(ctx, page, ["Cross outside", "Boxed button", 'Iframe "Deep"']);
            const list = await page.editor.snapshot({ root: { role: "list" } });
            ctx.expect(list).toMatch(/^- list "Fruit"/);
            ctx.expect(list).toContain("Apple");
            ctx.expect(list).not.toContain("Outside button");

            const regions = [...snapshot.matchAll(/region "Box" \[ref=((?:f\d+-)?e\d+)\]/g)].map((match) => match[1]);
            const inSame = regions.find((ref) => ref.startsWith("e"));
            const inDeep = regions.find((ref) => ref.startsWith("f"));
            for (const ref of [inSame, inDeep]) {
                const box = await page.editor.snapshot({ root: { ref } });
                ctx.expect(box).toMatch(/^- region "Box"/);
                ctx.expect(box).toContain("Boxed button");
                ctx.expect(box).not.toContain("outside");
            }
            const deep = /Iframe "Deep" \[ref=(f\d+-e\d+)\]/.exec(snapshot)?.[1];
            const inner = await page.editor.snapshot({ root: { ref: deep } });
            ctx.expect(inner).toMatch(/^- Iframe "Deep" \[ref=f\d+-e\d+\]\n {2}- button "Child outside" \[ref=f\d+-e\d+\]/);
            await ctx.expect.rejects(() => page.editor.snapshot({ root: {} }), { message: "Object locator requires exactly one of" });
        });
    }),

    test("frame numbers stay the same over scoped and new snapshots", async (ctx) => {
        await withSite(ctx, "/numbers", async (page) => {
            const snapshot = await snapshotWith(ctx, page, ["first button", "second button"]);
            const first = buttonLine(snapshot, "first button");
            const second = buttonLine(snapshot, "second button");

            const scoped = await page.editor.snapshot({ root: "#second" });
            ctx.expect(buttonLine(scoped, "second button").ref).toBe(second.ref);
            await page.editor.snapshot({ root: "button", interactive: true });
            ctx.expect(buttonLine(await page.editor.snapshot(), "second button").ref).toBe(second.ref);
            await page.editor.click({ ref: second.ref });
            await snapshotWith(ctx, page, ["second clicked"]);

            await page.editor.evaluate("document.querySelector('#first').remove()");
            const rest = await snapshotWith(ctx, page, ["second clicked"]);
            ctx.expect(rest).toContain(`[ref=${second.ref}]`);
            await ctx.expect.rejects(() => page.editor.click({ ref: first.ref }), { message: "iframe that is gone" });

            await page.editor.evaluate(`(() => { const added = document.createElement('iframe');
                const url = new URL('/leaf?n=third', location.href);
                url.hostname = 'localhost';
                added.src = url.href;
                document.body.append(added); })()`);
            const third = buttonLine(await snapshotWith(ctx, page, ["third button"]), "third button");
            ctx.expect([first.prefix, second.prefix]).not.toContain(third.prefix);
            await ctx.expect.rejects(() => page.editor.click({ ref: "f99-e1" }), { message: "which no snapshot of this host has shown" });
        });
    }),

    test("the hint of a shortened snapshot suggests only what is not in use", async (ctx) => {
        await withSite(ctx, "/hint", async (page) => {
            await snapshotWith(ctx, page, ["Item number 79"]);
            const cases = [
                [{ maxChars: 400 }, "Pass root: { ref } or interactive: true."],
                [{ maxChars: 400, interactive: true }, "Pass root: { ref }."],
                [{ maxChars: 400, root: "ul" }, "Pass interactive: true or a root deeper in the tree."],
                [{ maxChars: 400, root: "ul", interactive: true }, "Pass a root deeper in the tree, or a larger maxChars."],
                [{ maxNodes: 4, root: "ul", interactive: true }, "Pass a root deeper in the tree, or a larger maxNodes."],
            ];
            for (const [options, advice] of cases) {
                const lines = (await page.editor.snapshot(options)).split("\n");
                const hint = lines[lines.length - 1];
                ctx.expect([JSON.stringify(options), hint.startsWith("# Shortened at "), hint.endsWith(advice)])
                    .toEqual([JSON.stringify(options), true, true]);
            }
        });
    }),
];
