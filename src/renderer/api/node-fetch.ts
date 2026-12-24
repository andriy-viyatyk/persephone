/**
 * Node.js HTTP client — bypasses Chromium's network stack for full header control.
 *
 * Uses Node's http/https modules directly (available because nodeIntegration: true).
 * No automatic headers (Origin, User-Agent, Sec-Fetch-*, etc.) are injected.
 * Returns a standard web Response object.
 *
 * Used by:
 *  - `app.fetch()` — script API for HTTP requests
 *  - the bundled REST Client board — for executing requests
 *
 * Based on the proven implementation in av-player/src/main/network/nodeHttpFetch.ts.
 */

import type { IFetchOptions } from "./types/app";
import { TorChannel } from "../../ipc/tor-ipc";
import { settings } from "./settings/settings";
import { agentFor, parseProxy, type ProxyRoute } from "./proxy-tunnel";
import {
    assertBoardNetworkAllowed, assertBoardProxyAllowed, pinnedLookup, type BoardNetworkAddress,
} from "../../shared/board-network-guard";
import type { BoardNetworkPolicy } from "../../shared/board/board-grant";
import { isRedirectStatus, redirectHop, type RedirectHop } from "../../shared/http-redirect";

const https = require("https") as typeof import("https");
const http = require("http") as typeof import("http");
const zlib = require("zlib") as typeof import("zlib");
const { pipeline } = require("stream") as typeof import("stream");
const dns = require("dns").promises as typeof import("dns/promises");
const net = require("net") as typeof import("net");
const { ipcRenderer } = require("electron") as typeof import("electron");

/** Default HTTPS agent with keep-alive for connection reuse. */
const defaultHttpsAgent = new https.Agent({
    keepAlive: true,
    maxSockets: 8,
    keepAliveMsecs: 30000,
    timeout: 60000,
    rejectUnauthorized: true,
});

/** HTTPS agent that skips SSL certificate validation. */
const insecureHttpsAgent = new https.Agent({
    keepAlive: true,
    maxSockets: 8,
    keepAliveMsecs: 30000,
    timeout: 60000,
    rejectUnauthorized: false,
});

function createDecompressor(contentEncoding: string | undefined): NodeJS.ReadWriteStream | undefined {
    if (contentEncoding === "gzip") return zlib.createGunzip();
    if (contentEncoding === "deflate") return zlib.createInflate();
    if (contentEncoding === "br") return zlib.createBrotliDecompress();
    if (contentEncoding === "zstd") {
        // createZstdDecompress was added in Node 23; not yet in @types/node.
        const z = zlib as typeof zlib & { createZstdDecompress(): NodeJS.ReadWriteStream };
        return z.createZstdDecompress();
    }
    return undefined;
}

export function nodeFetch(
    url: string,
    options?: IFetchOptions & { boardNetworkPolicy?: BoardNetworkPolicy },
): Promise<Response> {
    const method = options?.method ?? "GET";
    const headers = options?.headers ?? {};
    const body = options?.body ?? null;
    const timeout = options?.timeout ?? 30000;
    const maxRedirects = options?.maxRedirects ?? 10;
    const rejectUnauthorized = options?.rejectUnauthorized !== false;

    return (async () => {
        if (options?.tor && options.proxy) throw new TypeError("fetch: use either `tor` or `proxy`, not both.");
        const lease = options?.tor ? await acquireTorRoute(options.signal) : undefined;
        const route = lease?.route ?? (options?.proxy ? parseProxy(options.proxy) : undefined);
        try {
            const response = await doFetch(url, method, headers, body, timeout, maxRedirects,
                rejectUnauthorized, options?.signal, route, options?.boardNetworkPolicy);
            return lease ? releaseWithBody(response, lease.release, options?.signal) : response;
        } catch (error: unknown) {
            lease?.release();
            throw error;
        }
    })();
}

/** Marks the Tor route: a proxy that the caller named is also SOCKS5 or HTTP. */
type TorRoute = ProxyRoute & { viaTor: true };

interface TorRouteLease {
    route: TorRoute;
    release(): void;
}

async function acquireTorRoute(signal?: AbortSignal): Promise<TorRouteLease> {
    if (signal?.aborted) throw new Error("The HTTP request was aborted.");
    await settings.wait();
    if (signal?.aborted) throw new Error("The HTTP request was aborted.");
    const torExePath = settings.get<string>("tor.exe-path");
    const socksPort = settings.get<number>("tor.socks-port");
    const acquire = ipcRenderer.invoke(
        TorChannel.fetchAcquire, torExePath, socksPort,
    ) as Promise<{ success: true; socksPort: number } | { success: false; error: string }>;
    let released = false;
    const release = (): void => {
        if (released) return;
        released = true;
        ipcRenderer.send(TorChannel.fetchRelease);
    };
    if (!signal) {
        const result = await acquire;
        if (result.success === false) throw new Error(result.error);
        return { route: torRoute(result.socksPort), release };
    }
    let abortListener: (() => void) | undefined;
    const aborted = new Promise<never>((_resolve, reject) => {
        abortListener = () => reject(new Error("The HTTP request was aborted."));
        signal.addEventListener("abort", abortListener, { once: true });
    });
    try {
        const result = await Promise.race([acquire, aborted]);
        if (result.success === false) throw new Error(result.error);
        return { route: torRoute(result.socksPort), release };
    } catch (error: unknown) {
        void acquire.then((result) => { if (result.success) release(); }, () => {});
        throw error;
    } finally {
        if (abortListener) signal.removeEventListener("abort", abortListener);
    }
}

function torRoute(port: number): TorRoute {
    return { kind: "socks5", host: "127.0.0.1", port, viaTor: true };
}

function releaseWithBody(response: Response, release: () => void, signal?: AbortSignal): Response {
    const body = response.body;
    if (!body) { release(); return response; }
    const reader = body.getReader();
    let finished = false;
    const finish = (): void => {
        if (finished) return;
        finished = true;
        signal?.removeEventListener("abort", finish);
        release();
    };
    if (signal?.aborted) finish();
    else signal?.addEventListener("abort", finish, { once: true });
    const wrapped = new ReadableStream<Uint8Array>({
        async pull(controller) {
            try {
                const result = await reader.read();
                if (result.done) { finish(); controller.close(); }
                else controller.enqueue(result.value);
            } catch (error: unknown) { finish(); controller.error(error); }
        },
        async cancel(reason) {
            try { await reader.cancel(reason); } finally { finish(); }
        },
    });
    return new Response(wrapped, { status: response.status, statusText: response.statusText, headers: response.headers });
}

function doFetch(
    url: string,
    method: string,
    headers: Record<string, string>,
    body: string | ReadableStream | null,
    timeout: number,
    maxRedirects: number,
    rejectUnauthorized: boolean,
    signal?: AbortSignal,
    route?: ProxyRoute,
    boardPolicy?: BoardNetworkPolicy,
): Promise<Response> {
    return new Promise((resolve, reject) => {
        const urlObj = new URL(url);
        const isHttps = urlObj.protocol === "https:";

        const prepare = async (): Promise<{ addresses?: BoardNetworkAddress[]; route?: ProxyRoute }> => {
            if (!boardPolicy) return { route };
            const dependencies = { lookup: dns.lookup, isIP: net.isIP };
            let checked = route;
            // Persephone's own Tor is not the board's choice. A named proxy is checked before anything else is asked.
            if (route && !("viaTor" in route)) {
                checked = { ...route, ...await assertBoardProxyAllowed(route.host, route.port, boardPolicy, dependencies) };
            }
            // A Tor exit cannot reach the local network; a proxy the board named can, so its names are checked here.
            const addresses = await assertBoardNetworkAllowed(
                urlObj, boardPolicy, dependencies, { resolveNames: !(route && "viaTor" in route) },
            );
            return { route: checked, ...(route ? {} : { addresses }) };
        };

        void prepare().then((pinned) => {

        if (route && !isHttps && urlObj.protocol !== "http:") {
            reject(new TypeError(`Unsupported protocol: ${urlObj.protocol}`));
            return;
        }
        const isPinnedBoardRequest = Boolean(boardPolicy && !route && pinned.addresses);
        const agent = pinned.route
            ? agentFor(pinned.route, isHttps, rejectUnauthorized)
            : isPinnedBoardRequest
                ? isHttps
                    ? new https.Agent({ keepAlive: false, rejectUnauthorized })
                    : new http.Agent({ keepAlive: false })
                : isHttps ? (rejectUnauthorized ? defaultHttpsAgent : insecureHttpsAgent) : undefined;

        const lookup = pinned.addresses
            ? pinnedLookup(pinned.addresses) as typeof import("dns").lookup
            : undefined;
        const reqOptions = {
            hostname: urlObj.hostname,
            port: urlObj.port || (isHttps ? 443 : 80),
            path: urlObj.pathname + urlObj.search,
            method,
            headers,
            agent,
            timeout,
            ...(lookup ? { lookup } : {}),
        };

        const lib = isHttps ? https : http;
        const req = lib.request(reqOptions, (res) => {
            // Handle redirects (301, 302, 303, 307, 308)
            if (res.statusCode && isRedirectStatus(res.statusCode)) {
                const location = res.headers.location;

                if (!location) {
                    res.destroy();
                    reject(new Error(`Redirect ${res.statusCode} without Location header`));
                    return;
                }

                if (maxRedirects <= 0) {
                    res.destroy();
                    reject(new Error("Too many redirects"));
                    return;
                }

                // The active HTTP response owns this end listener until the redirect
                // response is drained; a view/model disposer must not touch the request.
                // Drain the redirect response body
                res.resume();
                res.on("end", () => {});

                let hop: RedirectHop;
                try {
                    hop = redirectHop({ url, method, headers }, res.statusCode, location);
                } catch (error: unknown) {
                    res.destroy();
                    reject(error);
                    return;
                }

                // Cancel the original body stream if switching to GET
                if (hop.dropBody && body && typeof body !== "string") {
                    body.cancel().catch(() => {});
                }

                doFetch(
                    hop.url,
                    hop.method,
                    hop.headers,
                    hop.dropBody ? null : body,
                    timeout,
                    maxRedirects - 1,
                    rejectUnauthorized,
                    signal,
                    route,
                    boardPolicy,
                ).then(resolve, reject);

                return;
            }

            // Build response headers
            const responseHeaders = new Headers();
            for (const [k, v] of Object.entries(res.headers)) {
                responseHeaders.set(k, Array.isArray(v) ? v.join(", ") : v || "");
            }

            // Some status codes have no body
            const hasBody = method !== "HEAD" &&
                res.statusCode &&
                res.statusCode !== 101 &&
                res.statusCode !== 103 &&
                res.statusCode !== 204 &&
                res.statusCode !== 205 &&
                res.statusCode !== 304;

            // Decompression
            const decompressor = hasBody ? createDecompressor(res.headers["content-encoding"]) : undefined;
            let responseStream = res as NodeJS.ReadableStream;
            // pipeline, not pipe: a source that is cut off must fail the decompressed stream. It also destroys
            // the response when decompression fails. The body's "error" listener reports the error.
            if (decompressor) responseStream = pipeline(res, decompressor, () => {});

            // Remove content-encoding since we've decompressed
            responseHeaders.delete("content-encoding");

            // Wrap Node stream as web ReadableStream
            let isCancelled = false;
            let bodyController: ReadableStreamDefaultController<Uint8Array> | undefined;
            const readableStream = new ReadableStream<Uint8Array>({
                start(controller) {
                    bodyController = controller;
                    responseStream.on("data", (chunk) => {
                        if (!isCancelled) {
                            try {
                                controller.enqueue(new Uint8Array(chunk));
                                if (controller.desiredSize !== null && controller.desiredSize <= 0) {
                                    (responseStream as NodeJS.ReadableStream & { pause?(): void }).pause?.();
                                }
                            } catch {
                                // Stream likely cancelled
                            }
                        }
                    });

                    responseStream.on("end", () => {
                        if (!isCancelled) {
                            try {
                                controller.close();
                            } catch {
                                // Already closed
                            }
                        }
                    });

                    responseStream.on("error", (err) => {
                        if (!isCancelled) {
                            try {
                                controller.error(err);
                            } catch {
                                // Already closed
                            }
                        }
                    });
                },
                pull() {
                    (responseStream as NodeJS.ReadableStream & { resume?(): void }).resume?.();
                },
                cancel() {
                    isCancelled = true;
                    if (responseStream !== res) {
                        (responseStream as NodeJS.ReadableStream & { destroy?(): void }).destroy?.();
                    }
                    res.destroy();
                },
            });
            signal?.addEventListener("abort", () => {
                if (responseStream !== res) {
                    (responseStream as NodeJS.ReadableStream & { destroy?(): void }).destroy?.();
                }
                res.destroy();
                // A destroyed response emits neither "end" nor "error", so without this a
                // reader waiting on the body would never settle after an abort.
                if (!isCancelled) {
                    isCancelled = true;
                    try {
                        bodyController?.error(new DOMException("The HTTP request was aborted.", "AbortError"));
                    } catch {
                        // Already closed
                    }
                }
            }, { once: true });

            resolve(
                new Response(hasBody ? readableStream : null, {
                    status: res.statusCode || 200,
                    statusText: res.statusMessage || "OK",
                    headers: responseHeaders,
                }),
            );
        });

        // The request owns its timeout/error listeners through completion or failure.
        req.on("timeout", () => {
            req.destroy();
            reject(new Error(`Request timeout [${timeout}ms]: ${url}`));
        });

        req.on("error", (err) => {
            reject(err);
        });

        if (signal?.aborted) {
            req.destroy();
            reject(new Error("The HTTP request was aborted."));
        } else {
            signal?.addEventListener("abort", () => {
                req.destroy();
                reject(new Error("The HTTP request was aborted."));
            }, { once: true });
        }

        // Send request body
        if (body && typeof body === "string") {
            req.end(body);
        } else if (body) {
            const reader = (body as ReadableStream).getReader();
            const pump = async () => {
                try {
                    const { done, value } = await reader.read();
                    if (done) {
                        req.end();
                        return;
                    }
                    req.write(value);
                    await pump();
                } catch (err) {
                    req.destroy();
                    reject(err);
                }
            };
            pump();
        } else {
            req.end();
        }
        }).catch(reject);
    });
}
