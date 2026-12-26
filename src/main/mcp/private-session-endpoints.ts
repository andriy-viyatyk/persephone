import { randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";
import { loadSdk, requireSdk } from "./sdk";
import { McpSessionHost, isAllowedLoopbackHost, parseJsonBody, respondParseError, respondSessionError } from "./mcp-session-host";
import type { AgentTipsRegistry } from "./agent-tips";
import type { McpServerInstance } from "./sdk";
import { codedError } from "../../shared/coded-error";
import { BoardRoot } from "../../shared/board/board-root";

const MAX_ENDPOINTS = 64;
const MAX_TRANSPORTS = 64;
const MAX_TRANSPORTS_PER_TOKEN = 4;
// No idle expiry. Unlike the public server, every session here belongs to a grant
// that its board revokes when the agent session closes or the service stops, which closes the
// session too; MAX_TRANSPORTS_PER_TOKEN and MAX_ENDPOINTS bound the rest. An idle timeout only broke
// agents waiting in Wake mode: after 30 quiet minutes their next tool call failed with "Invalid session".

interface EndpointGrant { boardRoot: string; tokenBytes: Buffer }

const grants = new Map<string, EndpointGrant>();
const pendingTransports = new Map<string, number>();
let server: http.Server | undefined;
let startPromise: Promise<string> | undefined;
let endpointUrl: string | undefined;
let statusChanged: (() => void) | undefined;
let createServer: PrivateMcpEndpointStartDependencies["createServer"] | undefined;
let shuttingDown = false;

export interface PrivateMcpEndpointStartDependencies {
    statusChanged: () => void;
    createServer: (tips: AgentTipsRegistry) => McpServerInstance;
}

function broadcast(): void { statusChanged?.(); }

const host = new McpSessionHost<string>({
    createServer: (tips) => {
        if (!createServer) throw new Error("Private MCP endpoint is not initialized");
        return createServer(tips);
    },
    allowedSdkHosts: () => {
        const address = server?.address();
        const port = address && typeof address !== "string" ? address.port : 0;
        return [`127.0.0.1:${port}`];
    },
    onChange: broadcast,
});

function authorizedToken(req: http.IncomingMessage): string | undefined {
    const header = req.headers.authorization;
    if (typeof header !== "string") return undefined;
    const match = /^Bearer ([0-9a-f]{64})$/.exec(header);
    if (!match) return undefined;
    const token = match[1].toLowerCase();
    const candidate = Buffer.from(token, "hex");
    for (const [key, grant] of grants) {
        if (timingSafeEqual(candidate, grant.tokenBytes)) return key;
    }
    return undefined;
}

function unauthorized(res: http.ServerResponse): void {
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Unauthorized" }));
}

async function startTransport(token: string, req: http.IncomingMessage, res: http.ServerResponse, body: unknown): Promise<void> {
    const owned = [...host.entries()].filter(([, record]) => record.owner === token);
    const pendingForToken = pendingTransports.get(token) ?? 0;
    if (owned.length + pendingForToken >= MAX_TRANSPORTS_PER_TOKEN) {
        if (owned.length === 0) {
            res.writeHead(503, { "Content-Type": "application/json", "Retry-After": "1" });
            res.end(JSON.stringify({ error: "MCP endpoint busy" }));
            return;
        }
        // Prefer one with no open stream. The per-grant limit still holds, so with none the oldest goes.
        const oldest = host.oldest(record => record.owner === token && record.openStreams === 0, "less-or-equal")
            ?? host.oldest(record => record.owner === token, "less-or-equal");
        await host.closeSession(oldest?.[1].transport.sessionId, "awaited");
    }
    const pendingTotal = [...pendingTransports.values()].reduce((sum, count) => sum + count, 0);
    if (host.size + pendingTotal >= MAX_TRANSPORTS) {
        res.writeHead(503, { "Content-Type": "application/json", "Retry-After": "1" });
        res.end(JSON.stringify({ error: "MCP endpoint busy" }));
        return;
    }
    pendingTransports.set(token, (pendingTransports.get(token) ?? 0) + 1);

    try {
        await host.startSession(token, req, res, body);
    } finally {
        const remaining = (pendingTransports.get(token) ?? 1) - 1;
        if (remaining > 0) pendingTransports.set(token, remaining);
        else pendingTransports.delete(token);
    }
}

async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const address = server?.address();
    const port = address && typeof address !== "string" ? address.port : 0;
    if (!isAllowedLoopbackHost(req.headers.host, [`127.0.0.1:${port}`], "exact") || req.headers.origin !== undefined) {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Forbidden" }));
        return;
    }
    const token = authorizedToken(req);
    if (!token) { unauthorized(res); return; }
    if (new URL(req.url ?? "/", endpointUrl).pathname !== "/mcp") {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Not found" }));
        return;
    }
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    try {
        if (req.method === "POST") {
            const body = await parseJsonBody(req);
            const session = sessionId ? host.get(sessionId) : undefined;
            if (sessionId && session?.owner === token) {
                host.touch(sessionId);
                await host.handleExisting(sessionId, req, res, body);
            } else if (!sessionId && requireSdk().isInitializeRequest(body)) {
                await startTransport(token, req, res, body);
            } else {
                respondSessionError(res, sessionId);
            }
        } else if (req.method === "GET" || req.method === "DELETE") {
            const session = sessionId ? host.get(sessionId) : undefined;
            if (!sessionId || !session || session.owner !== token) {
                respondSessionError(res, sessionId);
                return;
            }
            host.touch(sessionId);
            await host.handleExisting(sessionId, req, res);
        } else {
            res.writeHead(405, { "Content-Type": "text/plain" });
            res.end("Method not allowed");
        }
    } catch (error) {
        if (respondParseError(res, error)) return;
        console.error("Private MCP HTTP handler error:", error);
        if (!res.headersSent) { res.writeHead(500); res.end(JSON.stringify({ error: "Internal server error" })); }
    }
}

async function ensureServer(): Promise<string> {
    if (endpointUrl && server) return endpointUrl;
    startPromise ??= listen().finally(() => { startPromise = undefined; });
    return startPromise;
}

async function listen(): Promise<string> {
    await loadSdk();
    return new Promise<string>((resolve, reject) => {
        const nextServer = http.createServer((req, res) => { void handleRequest(req, res); });
        const onStartupError = (error: Error): void => reject(error);
        nextServer.once("error", onStartupError);
        nextServer.listen(0, "127.0.0.1", () => {
            nextServer.removeListener("error", onStartupError);
            nextServer.on("error", (error: Error) => console.error("Private MCP HTTP server error:", error.message));
            server = nextServer;
            const address = nextServer.address();
            if (!address || typeof address === "string") { reject(new Error("Private MCP listener did not bind an IP port")); return; }
            endpointUrl = `http://127.0.0.1:${address.port}/mcp`;
            broadcast();
            resolve(endpointUrl);
        });
    });
}

export function initializePrivateMcpEndpoints(dependencies: PrivateMcpEndpointStartDependencies): void {
    statusChanged = dependencies.statusChanged;
    createServer = dependencies.createServer;
}

export async function issuePrivateMcpEndpoint(boardRoot: string): Promise<{ url: string; headers: { Authorization: string }; token: string }> {
    if (shuttingDown) throw codedError("service-exited", "Private MCP endpoint is shutting down");
    if (grants.size >= MAX_ENDPOINTS) throw codedError("service-busy", "Private MCP endpoint busy");
    const token = randomBytes(32).toString("hex");
    const url = await ensureServer();
    if (shuttingDown) throw codedError("service-exited", "Private MCP endpoint is shutting down");
    if (grants.size >= MAX_ENDPOINTS) throw codedError("service-busy", "Private MCP endpoint busy");
    grants.set(token, { boardRoot, tokenBytes: Buffer.from(token, "hex") });
    broadcast();
    return { url, headers: { Authorization: `Bearer ${token}` }, token };
}

export async function revokePrivateMcpEndpoint(token: string): Promise<void> {
    const grant = grants.get(token);
    if (!grant) return;
    grants.delete(token);
    for (const [id, record] of [...host.entries()]) if (record.owner === token) await host.closeSession(id, "awaited");
    grant.tokenBytes.fill(0);
    broadcast();
}

export async function revokePrivateMcpEndpointForBoard(boardRoot: string, token: string): Promise<void> {
    const grant = grants.get(token);
    if (!grant || !BoardRoot.from(grant.boardRoot).equals(boardRoot)) return;
    await revokePrivateMcpEndpoint(token);
}

export async function revokePrivateMcpEndpointsForBoard(boardRoot: string): Promise<void> {
    const key = BoardRoot.from(boardRoot).key;
    const tokens = [...grants].filter(([, grant]) => BoardRoot.from(grant.boardRoot).key === key).map(([token]) => token);
    for (const token of tokens) {
        const grant = grants.get(token);
        grant?.tokenBytes.fill(0);
        grants.delete(token);
    }
    for (const [sessionId, record] of [...host.entries()]) if (tokens.includes(record.owner)) await host.closeSession(sessionId, "awaited");
    if (tokens.length > 0) broadcast();
}

export async function shutdownPrivateMcpEndpoint(): Promise<void> {
    shuttingDown = true;
    for (const grant of grants.values()) grant.tokenBytes.fill(0);
    grants.clear();
    const pendingStart = startPromise;
    if (pendingStart) {
        try { await pendingStart; }
        catch { /* Listener startup failed; continue shutdown cleanup. */ }
    }
    for (const id of [...host.entries()].map(([id]) => id)) await host.closeSession(id, "awaited");
    const current = server;
    server = undefined;
    endpointUrl = undefined;
    broadcast();
    if (current) await new Promise<void>((resolve) => {
        current.close((): void => { resolve(); });
        current.closeAllConnections();
    });
}

export function getPrivateMcpClientCount(): number { return host.size; }
