// A pasted cURL command: the value of an option is never taken as the address (US-2570). Credentials are made up.
import { test } from "../../../lib/context.mjs";

const pageIds = async (active) => (await active.app.pages.all).map((page) => page.id);

/** Open the command as a link and return what the echo server received, read from the new page. */
async function sendCurl(ctx, command) {
    const before = await pageIds(ctx);
    const opened = async (active) => (await pageIds(active)).filter((id) => !before.includes(id));
    try {
        const outcome = await ctx.script(`try { await app.openRawLink(${JSON.stringify(command)}); return "ok"; }
            catch (e) { return "error: " + e.message; }`);
        ctx.expect(outcome).toBe("ok");
        return await ctx.waitFor(async (active) => {
            for (const id of await opened(active)) {
                try {
                    const echo = JSON.parse(await active.app.pages[id].content);
                    if (echo?.url?.startsWith("/echo")) return echo;
                } catch { /* not loaded yet, or not the echo page */ }
            }
            return null;
        }, (echo) => echo !== null, { timeout: 10000 });
    } finally {
        for (const id of await opened(ctx)) {
            try { await ctx.app.pages.closePage(id); } catch { /* cleanup must not hide the test failure */ }
        }
    }
}

const basic = (credentials) => `Basic ${Buffer.from(credentials, "utf8").toString("base64")}`;

export default [
    test("curl link: -u, -o and two -d reach the address", async (ctx) => {
        const url = ctx.httpUrl("/echo?case=user");
        const echo = await sendCurl(ctx, `curl -sS -u alice:s3cret -o out.json -d a=1 -d b=2 "${url}"`);
        ctx.expect(echo.method).toBe("POST");
        ctx.expect(echo.url).toBe("/echo?case=user");
        ctx.expect(echo.body).toBe("a=1&b=2");
        ctx.expect(echo.headers.authorization).toBe(basic("alice:s3cret"));
        ctx.expect(echo.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    }),

    test("curl link: combined short flags and value options", async (ctx) => {
        const url = ctx.httpUrl("/echo?case=combined");
        const echo = await sendCurl(ctx, `curl -sSLo out.json -XPUT -A my-agent -e http://ref.example/ -b k=v `
            + `--max-time 5 --data-urlencode "q=a b&c" ${url}`);
        ctx.expect(echo.method).toBe("PUT");
        ctx.expect(echo.url).toBe("/echo?case=combined");
        ctx.expect(echo.headers["user-agent"]).toBe("my-agent");
        ctx.expect(echo.headers.referer).toBe("http://ref.example/");
        ctx.expect(echo.headers.cookie).toBe("k=v");
        ctx.expect(echo.body).toBe("q=a%20b%26c");
    }),

    test("curl link: -G sends the data in the query", async (ctx) => {
        const url = ctx.httpUrl("/echo?case=get");
        const echo = await sendCurl(ctx, `curl -G -u u:p -d x=1 -d y=2 "${url}"`);
        ctx.expect(echo.method).toBe("GET");
        ctx.expect(echo.url).toBe("/echo?case=get&x=1&y=2");
        ctx.expect(echo.body).toBe("");
    }),
];
