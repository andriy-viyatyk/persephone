import { createServer } from "node:http";

const echo = (request, response) => {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ url: request.url, headers: request.headers }));
};

async function startOrigin(serve) {
    const requests = [];
    const server = createServer((request, response) => {
        requests.push({ url: request.url, headers: request.headers });
        const url = new URL(request.url, "http://127.0.0.1");
        const to = url.pathname.includes("/redirect") ? url.searchParams.get("to") : null;
        if (to !== null) {
            response.writeHead(302, { Location: to });
            response.end();
        } else {
            serve(request, response);
        }
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    return {
        origin: `http://127.0.0.1:${server.address().port}`,
        requests,
        close: () => new Promise((resolve) => {
            server.closeAllConnections();
            server.close(resolve);
        }),
    };
}

/**
 * Two loopback origins. `GET …/redirect…?to=<value>` answers 302 with `Location: <value>`;
 * every other request goes to `serve`, which by default echoes its URL and headers.
 */
export async function startRedirectOrigins(serve = echo) {
    const a = await startOrigin(serve);
    const b = await startOrigin(serve);
    return { a, b, close: () => Promise.all([a.close(), b.close()]) };
}
