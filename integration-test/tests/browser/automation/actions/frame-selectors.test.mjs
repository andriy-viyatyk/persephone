// The `frame=` selector step and the point of an element in a frame (US-2663).
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { test } from "../../../../lib/context.mjs";
import { closeBrowserPage, fixturePage, openBrowserPage } from "../../helpers.mjs";
import { errorOf, inApp } from "../../../helpers/offstage.mjs";

const CHILD = readFileSync(new URL("../../../../fixtures/http/browser/automation/frame-selectors-child.html", import.meta.url));
/** Same origin, `data:` (another origin, same process), the same host on a second port, another site. */
const KINDS = ["same", "opaque", "port", "cross"];
/**
 * Each kind, and a cross-site frame inside a same-origin one: the selector that enters it, the `window.name` and the
 * snapshot title of the frame, its `<iframe>` in the page, and its offset in that frame.
 */
const PLACES = [
    ...KINDS.map((id) => ({ at: `frame=#${id} >> `, frame: id, top: id, offset: 0 })),
    { at: "frame=#nest >> frame=iframe >> ", frame: "inner", top: "nest", offset: 280 },
];
const ALL = [...KINDS, "nest"];
/** The centre of the fixture's `#btn` in the viewport of its frame. */
const BTN = { x: 80, y: 50 };

async function withSecondPort(run) {
    const server = createServer((_request, response) => {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(CHILD);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
        await run(server.address().port);
    } finally {
        server.closeAllConnections();
        server.close();
    }
}

/** Open the fixture with the named frames and wait until they are loaded. */
async function withFrames(ctx, only, run, { style } = {}) {
    await withSecondPort(async (port) => {
        const query = new URLSearchParams({ only: only.join(",") || "none", port: String(port), ...(style ? { style } : {}) });
        const page = await openBrowserPage(ctx, `${fixturePage(ctx, "automation", "frame-selectors-top.html")}?${query}`);
        try {
            const editor = ctx.app.pages[page.id].editor;
            await ctx.waitFor(() => editor.evaluate("window.loaded && window.loaded.length"), (count) => count === only.length, { timeout: 10000 });
            await run(editor, page);
        } finally {
            await closeBrowserPage(ctx, page);
        }
    });
}

/** The first message of a frame that has all these values; fails when none arrives. Clears the log. */
async function received(ctx, editor, wanted) {
    const match = (entry) => Object.entries(wanted).every(([key, value]) => entry[key] === value);
    let log = [];
    try {
        log = await ctx.waitFor(() => editor.evaluate("window.frameLog"), (entries) => entries.some(match), { timeout: 3000 });
    } catch (error) {
        throw new Error(`No frame message ${JSON.stringify(wanted)}; got ${JSON.stringify(await editor.evaluate("window.frameLog"))}`, { cause: error });
    }
    await editor.evaluate("window.frameLog.length = 0");
    return log.find(match);
}

const logged = (editor) => editor.evaluate("window.frameLog.map((entry) => entry.type + ':' + entry.frame + ':' + entry.id)");
const failure = async (run) => String((await errorOf(run))?.message ?? "resolved");

/** The ref of a snapshot line below the `Iframe` line of a frame. */
function refIn(snapshot, frame, label) {
    const lines = snapshot.split("\n");
    const start = lines.findIndex((line) => line.includes(`Iframe "${frame} frame"`));
    if (start < 0) throw new Error(`No Iframe line of ${frame}`);
    const depth = lines[start].search(/\S/);
    for (const line of lines.slice(start + 1)) {
        if (line.search(/\S/) <= depth) break;
        const ref = line.includes(label) && /\[ref=((?:f\d+-)?e\d+)\]/.exec(line)?.[1];
        if (ref) return { ref };
    }
    throw new Error(`No ${label} in frame ${frame}`);
}

const near = (ctx, actual, expected) => {
    for (const key of Object.keys(expected)) {
        ctx.expect([key, Math.abs(actual[key] - expected[key]) <= 1, actual[key], expected[key]])
            .toEqual([key, true, actual[key], expected[key]]);
    }
};

/** The page box of `#btn` under an `<iframe>` with a 10 px border and 20 px padding, scaled by `scale`. */
async function expectedButtonBox(editor, { top, offset }, scale) {
    const frame = await editor.evaluate(`(() => { const r = document.querySelector('#${top}').getBoundingClientRect(); return { x: r.left, y: r.top }; })()`);
    return { x: frame.x + (30 + 20) * scale, y: frame.y + (30 + offset + 30) * scale, width: 120 * scale, height: 40 * scale };
}

export default [
    test("frame= acts and reads in same-origin, opaque-origin and cross-site frames", async (ctx) => {
        await withFrames(ctx, KINDS, async (editor) => {
            const file = ctx.fixture("http/browser/automation/frame-selectors-child.html");
            for (const frame of KINDS) {
                const at = `frame=#${frame} >> `;
                const short = { timeout: 3000 };
                await editor.click(`${at}#btn`, short);
                await received(ctx, editor, { frame, type: "click", id: "btn", trusted: true });
                await editor.type(`${at}label=Frame name`, `name ${frame}`, short);
                await received(ctx, editor, { frame, type: "input", id: "name", value: `name ${frame}` });
                await editor.select(`${at}#choice`, "Beta", short);
                await received(ctx, editor, { frame, type: "change", id: "choice", value: "b" });
                await editor.check(`${at}#agree`, short);
                await received(ctx, editor, { frame, type: "change", id: "agree", value: true });
                await editor.pressKey("z", { target: `${at}#field`, ...short });
                await received(ctx, editor, { frame, type: "keydown", id: "field", key: "z" });
                await editor.setInputFiles(`${at}#file`, [file]);
                await received(ctx, editor, { frame, type: "change", id: "file", value: "frame-selectors-child.html" });
                await editor.hover(`${at}#hover`, short);
                await received(ctx, editor, { frame, type: "mouseover", id: "hover" });
                await editor.drag(`${at}#btn`, `${at}#hover`, short);
                await received(ctx, editor, { frame, type: "mouseup", id: "hover" });
                // Shown on hover only: the click forces :hover in the frame first.
                await editor.click(`${at}#reveal`, short);
                await received(ctx, editor, { frame, type: "click", id: "reveal" });
                await editor.type(`${at}#editor`, `edited ${frame}`, short);
                ctx.expect([frame, await editor.innerText(`${at}#editor`)]).toEqual([frame, `edited ${frame}`]);
                await editor.type(`${at}#name`, "slow", { slowly: true, submit: true, ...short });
                await received(ctx, editor, { frame, type: "keydown", id: "name", key: "Enter" });
                ctx.expect([frame, await editor.query(`${at}#name`, { fields: ["value"] })]).toEqual([frame, { matches: [{ value: "slow" }], truncated: false }]);
                ctx.expect([frame, await editor.innerText(`${at}#btn`)]).toEqual([frame, "Frame button"]);
                ctx.expect([frame, await editor.count(`${at}#btn`)]).toEqual([frame, 1]);
                ctx.expect([frame, await editor.isChecked(`${at}#agree`)]).toEqual([frame, true]);
            }

            const snapshot = await editor.snapshot();
            for (const frame of KINDS) {
                const button = refIn(snapshot, frame, 'button "Frame button"');
                const hover = refIn(snapshot, frame, 'button "Hover me"');
                await editor.evaluate("window.frameLog.length = 0");
                await editor.click(button, { timeout: 3000 });
                await received(ctx, editor, { frame, type: "click", id: "btn" });
                await editor.pressKey("r", { target: button, timeout: 3000 });
                await received(ctx, editor, { frame, type: "keydown", id: "btn", key: "r" });
                await editor.hover(hover, { timeout: 3000 });
                await received(ctx, editor, { frame, type: "mouseover", id: "hover" });
                await editor.drag(button, hover, { timeout: 3000 });
                await received(ctx, editor, { frame, type: "mouseup", id: "hover" });
            }
        });
    }),

    test("frame= types synthetically in a field of a frame and replaces what it holds", async (ctx) => {
        await withFrames(ctx, KINDS, async (editor) => {
            for (const frame of KINDS) {
                const at = `frame=#${frame} >> `;
                const short = { timeout: 3000 };
                const value = async () => (await editor.query(`${at}#name`, { fields: ["value"] })).matches[0].value;
                await editor.type(`${at}#name`, "old value", short);
                await editor.type(`${at}#name`, "slowly", { synthetic: true, slowly: true });
                ctx.expect([frame, await value()]).toEqual([frame, "slowly"]);
                await editor.type(`${at}#editor`, "synthetic", { synthetic: true });
                ctx.expect([frame, await editor.innerText(`${at}#editor`)]).toEqual([frame, "synthetic"]);
                await editor.evaluate("window.frameLog.length = 0");
                await editor.type(`${at}#field`, "sent", { synthetic: true, submit: true });
                await received(ctx, editor, { frame, type: "keydown", id: "field", key: "Enter" });
            }
        });
    }),

    test("frame= reaches a nested frame and takes role= and label=", async (ctx) => {
        await withFrames(ctx, ["nest"], async (editor) => {
            const inner = "frame=#nest >> frame=iframe >> ";
            await editor.waitFor({ selector: `${inner}#btn`, timeout: 5000 });
            await editor.click(`${inner}role=button[name="Frame button"]`, { timeout: 3000 });
            await received(ctx, editor, { frame: "inner", type: "click", id: "btn" });
            await editor.type(`${inner}label=Frame name`, "deep", { timeout: 3000 });
            await received(ctx, editor, { frame: "inner", type: "input", id: "name", value: "deep" });
            ctx.expect(await editor.isVisible(`${inner}role=button[name="Frame button"]`)).toBe(true);
            // A step reads one document: the frame in the frame is not part of it.
            ctx.expect(await editor.count('frame=#nest >> role=button[name="Frame button"]')).toBe(1);
            const snapshot = await editor.snapshot();
            await editor.click(refIn(snapshot, "inner", 'button "Frame button"'), { timeout: 3000 });
            await received(ctx, editor, { frame: "inner", type: "click", id: "btn" });
        });
        // A frame of another origin that is scrolled out of view is not drawn: role= still answers.
        await withFrames(ctx, ["opaque", "cross", "nest"], async (editor) => {
            for (const { at, frame } of [PLACES[1], PLACES[3], PLACES[4]]) {
                await editor.evaluate("window.scrollTo(0, 0)");
                await editor.waitFor({ selector: `${at}#btn`, timeout: 5000 });
                ctx.expect([frame, await editor.count(`${at}role=button[name="Frame button"]`)]).toEqual([frame, 1]);
                await editor.click(`${at}role=button[name="Frame button"]`, { timeout: 3000 });
                await received(ctx, editor, { frame, type: "click", id: "btn" });
            }
        }, { style: "margin-top:900px" });
    }),

    test("frame= waits, queries, and its refs are usable", async (ctx) => {
        await withFrames(ctx, ["same", "cross"], async (editor) => {
            await editor.waitFor({ selector: "frame=#cross >> #btn", timeout: 5000 });
            for (const frame of ["same", "cross"]) {
                const rows = await editor.query(`frame=#${frame} >> #btn`, { fields: ["ref", "role", "name", "text"] });
                const row = rows.matches[0];
                ctx.expect([frame, row.role, row.name, row.text]).toEqual([frame, "button", "Frame button", "Frame button"]);
                ctx.expect(row.ref).toMatch(frame === "cross" ? /^f\d+-e\d+$/ : /^e\d+$/);
                await editor.click({ ref: row.ref }, { timeout: 3000 });
                await received(ctx, editor, { frame, type: "click", id: "btn" });
                const byRef = await editor.query({ ref: row.ref }, { fields: ["role", "name"] });
                ctx.expect([frame, byRef.matches[0]]).toEqual([frame, { role: "button", name: "Frame button" }]);
                const box = await editor.boundingBox({ ref: row.ref });
                near(ctx, box, await editor.boundingBox(`frame=#${frame} >> #btn`));
                near(ctx, box, { width: 120, height: 40 });
            }
        });
    }),

    test("frame= works inside within, fillForm and a ref scope", async (ctx) => {
        await withFrames(ctx, ["same", "cross"], async (editor) => {
            await editor.click({ role: "button", name: "Frame button", within: "frame=#same" }, { timeout: 3000 });
            await received(ctx, editor, { frame: "same", type: "click", id: "btn" });
            await editor.fillForm([
                { name: "name", locator: { label: "Frame name", within: "frame=#cross" }, action: "type", value: "filled" },
                { name: "choice", locator: "frame=#same >> #choice", action: "select", value: "Beta" },
            ]);
            await received(ctx, editor, { frame: "same", type: "change", id: "choice", value: "b" });

            const owner = /Iframe "cross frame" \[ref=(e\d+)\]/.exec(await editor.snapshot())?.[1];
            await editor.click(`frame=ref=${owner} >> #btn`, { timeout: 3000 });
            await received(ctx, editor, { frame: "cross", type: "click", id: "btn" });
            // A ref of an element inside a frame scopes a chain there.
            for (const frame of ["same", "cross"]) {
                const scope = (await editor.query(`frame=#${frame} >> #controls`, { fields: ["ref"] })).matches[0].ref;
                await editor.click(`ref=${scope} >> #hover`, { timeout: 3000 });
                await received(ctx, editor, { frame, type: "click", id: "hover" });
                await editor.click({ role: "button", name: "Hover me", within: { ref: scope } }, { timeout: 3000 });
                await received(ctx, editor, { frame, type: "click", id: "hover" });
                ctx.expect(await editor.count(`ref=${scope} >> button`)).toBe(4);
            }
        });
    }),

    test("frame= scopes a snapshot root and an element screenshot", async (ctx) => {
        await withFrames(ctx, ["same", "cross"], async (editor, page) => {
            for (const frame of ["same", "cross"]) {
                await editor.waitFor({ selector: `frame=#${frame} >> #btn`, timeout: 5000 });
                const snapshot = await editor.snapshot({ root: `frame=#${frame} >> body` });
                ctx.expect(snapshot).toContain('button "Frame button"');
                ctx.expect(snapshot).not.toContain("Top button");
                const button = /button "Frame button" \[ref=((?:f\d+-)?e\d+)\]/.exec(snapshot)?.[1];
                await editor.click({ ref: button }, { timeout: 3000 });
                await received(ctx, editor, { frame, type: "click", id: "btn" });
                const sizes = await inApp(ctx, `const editor = app.pages.all.find((item) => item.id === ${JSON.stringify(page.id)}).editor;
                    const sizes = [];
                    for (const target of [${JSON.stringify(`frame=#${frame} >> #btn`)}, { ref: ${JSON.stringify(button)} }]) {
                        const shot = await editor.screenshot({ target });
                        const bytes = new DataView(Uint8Array.from(atob(shot.data), (c) => c.charCodeAt(0)).buffer);
                        sizes.push([bytes.getUint32(16) / devicePixelRatio, bytes.getUint32(20) / devicePixelRatio]);
                    }
                    JSON.stringify(sizes);`);
                for (const [width, height] of sizes) near(ctx, { width, height }, { width: 120, height: 40 });
            }
        });
    }),

    test("frame= waits for a late frame and names a missing one", async (ctx) => {
        await withFrames(ctx, [], async (editor) => {
            await editor.evaluate("setTimeout(() => addFrame('late', new URL('frame-selectors-child.html', location.href).href), 800)");
            await editor.click("frame=#late >> #btn", { timeout: 5000 });
            await received(ctx, editor, { frame: "late", type: "click", id: "btn" });
            ctx.expect(await failure(() => editor.click("frame=#none >> button", { timeout: 500 }))).toContain("No frame matches");
            ctx.expect(await failure(() => editor.innerText("frame=#none >> button"))).toContain("No frame matches");
            ctx.expect(await failure(() => editor.waitFor({ selector: "frame=#none >> button", timeout: 500 }))).toContain("No frame matches");
            ctx.expect(await editor.count("frame=#none >> button")).toBe(0);
            ctx.expect(await editor.isVisible("frame=#late >> frame=#none >> button")).toBe(false);
            await editor.waitFor({ selector: "frame=#none >> button", state: "detached", timeout: 2000 });
        });
        // A hover forced :hover in a frame that is gone at the next action.
        await withFrames(ctx, ["cross"], async (editor) => {
            await editor.hover("frame=#cross >> #hover", { timeout: 3000 });
            await editor.evaluate("document.querySelector('#cross').remove()");
            await editor.click("#top-btn", { timeout: 3000 });
        });
    }),

    test("frame= is strict without nth=", async (ctx) => {
        await withFrames(ctx, ["same", "opaque"], async (editor) => {
            const short = { timeout: 1000 };
            ctx.expect(await failure(() => editor.click("frame=iframe >> #btn", short))).toContain("Ambiguous frame step");
            await editor.click("frame=iframe >> nth=1 >> #btn", short);
            await received(ctx, editor, { frame: "opaque", type: "click", id: "btn" });
            await editor.click('frame=title="same frame" >> #btn', short);
            await received(ctx, editor, { frame: "same", type: "click", id: "btn" });
            ctx.expect(await failure(() => editor.click("frame=#box >> button", short))).toContain("not an <iframe>");
            ctx.expect(await failure(() => editor.click("frame=#same", short))).toContain("is the last step");
            ctx.expect(await failure(() => editor.click("frame= >> button", short))).toContain("frame= needs a step");
            ctx.expect(await failure(() => editor.click("frame=nth=1 >> button", short))).toContain("nth= goes after it");
            ctx.expect(await failure(() => editor.click("#frames >> frame=ref=e1 >> button", short))).toContain("must be the first selector step");
        });
    }),

    test("frame: a click and boundingBox are exact with border, padding, scroll, scale and zoom", async (ctx) => {
        for (const [style, scale] of [["transform:scale(0.7);transform-origin:0 0", 0.7], ["zoom:1.5", 1.5]]) {
            await withFrames(ctx, ALL, async (editor) => {
                await editor.evaluate("window.scrollTo(0, 40)");
                await editor.waitFor({ selector: "frame=#nest >> frame=iframe >> #btn", timeout: 5000 });
                const snapshot = await editor.snapshot();
                for (const place of PLACES) {
                    const { at, frame } = place;
                    for (const locator of [`${at}#btn`, refIn(snapshot, frame, 'button "Frame button"')]) {
                        await editor.evaluate("window.frameLog.length = 0");
                        await editor.click(locator, { timeout: 3000 });
                        near(ctx, await received(ctx, editor, { frame, type: "click", id: "btn" }), BTN);
                        near(ctx, await editor.boundingBox(locator), await expectedButtonBox(editor, place, scale));
                    }
                    // Below the fold of the frame: the click scrolls the frame and the page.
                    await editor.click(`${at}#far`, { timeout: 3000 });
                    await received(ctx, editor, { frame, type: "click", id: "far" });
                }
            }, { style: `border:10px solid #000;padding:20px;${style}` });
        }
    }),

    test("frame: an overlay of the page over a frame is reported", async (ctx) => {
        await withFrames(ctx, ALL, async (editor) => {
            await editor.waitFor({ selector: "frame=#nest >> frame=iframe >> #btn", timeout: 5000 });
            const snapshot = await editor.snapshot();
            const targets = PLACES.map((place) => ({ ...place, ref: refIn(snapshot, place.frame, 'button "Frame button"') }));
            const covered = async ({ at, ref }, overlay, iframe) => {
                for (const locator of [`${at}#btn`, ref]) {
                    const message = await failure(() => editor.click(locator, { timeout: 700 }));
                    ctx.expect(message).toContain(`covered by <div#${overlay}>`);
                    ctx.expect(message).toContain(`around the frame <iframe#${iframe}>`);
                }
                ctx.expect(await failure(() => editor.hover(`${at}#btn`, { timeout: 500 }))).toContain("covered by");
            };
            // An overlay in the middle document of a nested frame.
            const nested = targets[targets.length - 1];
            await editor.evaluate("document.querySelector('#nest').contentWindow.postMessage('cover', '*')");
            await covered(nested, "cover", "inner");
            await editor.evaluate(`(() => { const overlay = document.createElement('div'); overlay.id = 'overlay';
                overlay.style.cssText = 'position:fixed;inset:0;z-index:10'; document.body.append(overlay); })()`);
            for (const target of targets.slice(0, -1)) await covered(target, "overlay", target.top);
            ctx.expect((await logged(editor)).filter((entry) => entry.startsWith("click:"))).toEqual([]);
            for (const { at } of targets) await editor.click(`${at}#btn`, { timeout: 700, force: true, checkClick: false });
        });
    }),

    test("frame: a lost click in a frame is reported, a delivered one is not", async (ctx) => {
        await withFrames(ctx, ALL, async (editor, page) => {
            await editor.waitFor({ selector: "frame=#nest >> frame=iframe >> #btn", timeout: 5000 });
            const snapshot = await editor.snapshot();
            for (const { at, frame } of PLACES) {
                const ref = refIn(snapshot, frame, 'button "Vanish"');
                const error = await errorOf(() => editor.click(ref, { timeout: 3000 }));
                ctx.expect([frame, error?.code]).toEqual([frame, "click-not-dispatched"]);
            }
            // Chromium drops the input: no event reaches any window.
            const ignoreInput = (ignore) => inApp(ctx, `const model = app.pages.findPage(${JSON.stringify(page.id)}).mainEditor;
                const { ipcRenderer } = require("electron");
                await ipcRenderer.invoke("browser:cdp-send", model.id + "/" + model.state.get().activeTabId,
                    "Input.setIgnoreInputEvents", { ignore: ${ignore} });
                JSON.stringify(true);`);
            await ignoreInput(true);
            try {
                for (const locator of ["frame=#same >> #btn", refIn(snapshot, "opaque", 'button "Frame button"')]) {
                    const error = await errorOf(() => editor.click(locator, { timeout: 3000 }));
                    ctx.expect(error?.code).toBe("click-not-dispatched");
                }
            } finally {
                await ignoreInput(false);
            }
            // Listeners of the page that stop events do not see the events of a frame.
            await editor.evaluate(`(() => { for (const type of ['pointerdown','mousedown','mouseup','click'])
                addEventListener(type, (event) => event.stopImmediatePropagation(), true); })()`);
            for (const { at } of PLACES) await editor.click(`${at}#btn`, { timeout: 3000 });
            // Listeners of a frame that stop its events: the silence proves nothing.
            await editor.evaluate("(() => { for (const id of ['opaque', 'port']) document.getElementById(id).contentWindow.postMessage('swallow', '*'); })()");
            for (const id of ["opaque", "port"]) await editor.click(`frame=#${id} >> #btn`, { timeout: 3000 });
            // A click that navigates its frame, and a press that removes it.
            for (const id of ["same", "cross"]) {
                await editor.click(`frame=#${id} >> #navigate`, { timeout: 3000 });
                await editor.waitFor({ selector: `frame=#${id} >> #btn`, timeout: 5000 });
            }
            for (const id of ["cross", "same"]) {
                await editor.click(`frame=#${id} >> #drop-frame`, { timeout: 3000 });
                await editor.waitFor({ selector: `#${id}`, state: "detached", timeout: 3000 });
            }
        });
    }),

    test("frame= works on a background page", async (ctx) => {
        await withFrames(ctx, ["same", "cross"], async (editor, page) => {
            const other = await openBrowserPage(ctx, fixturePage(ctx, "automation", "background.html"));
            try {
                ctx.expect(await ctx.app.pages.activePage.id).toBe(other.id);
                for (const frame of ["same", "cross"]) {
                    let started = Date.now();
                    await editor.click(`frame=#${frame} >> #btn`, { timeout: 5000 });
                    ctx.expect(Date.now() - started < 5000).toBe(true);
                    await received(ctx, editor, { frame, type: "click", id: "btn" });
                    started = Date.now();
                    ctx.expect(await editor.count(`frame=#${frame} >> role=button[name="Frame button"]`)).toBe(1);
                    ctx.expect(Date.now() - started < 5000).toBe(true);
                }
                ctx.expect(await ctx.app.pages.activePage.id).toBe(other.id);
                ctx.expect(await ctx.app.pages[page.id].id).toBe(page.id);
            } finally {
                await closeBrowserPage(ctx, other);
            }
        });
    }),

    test("frame: a not-found timeout on a page with frames points to frame=", async (ctx) => {
        await withFrames(ctx, ["same"], async (editor) => {
            const short = { timeout: 500 };
            ctx.expect(await failure(() => editor.click("#btn", short))).toContain("frame=<iframe selector> >>");
            ctx.expect(await failure(() => editor.waitFor({ selector: "#btn", ...short }))).toContain("frame=<iframe selector> >>");
            // No hint without a visible frame.
            await editor.evaluate("document.querySelector('#same').style.display = 'none'");
            ctx.expect(await failure(() => editor.click("#btn", short))).not.toContain("frame=");
        });
    }),
];
