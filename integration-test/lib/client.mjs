import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { readCallMeta } from "../../src/shared/mcp-result-type.ts";

function rawDescription(result) {
    return JSON.stringify(result?.content ?? result, null, 2);
}

function failure(path, reason, raw) {
    return new Error(`MCP call ${path ?? "<overview>"} ${reason}. Raw reply: ${raw}`);
}

const PENDING_DIALOG_ROLES = new Set(["pending", "attention", "events", "marker"]);
const SUPPLEMENTARY_ROLES = new Set(["attention", "events", "truncated", "tip", "warning", "hint"]);

function decodePrimary(result, callPath, maxLengthSupplied, textOnly, allowDialog) {
    const blocks = Array.isArray(result?.content) ? result.content : [];
    const raw = rawDescription(result);
    if (result?.isError) throw failure(callPath, "returned isError", raw);
    const meta = readCallMeta(result?._meta);
    if (!meta.structured) throw failure(callPath, "returned no `persephone/blocks` metadata", raw);
    const roles = meta.blocks;

    if (meta.pending) {
        if (allowDialog && meta.pending.kind === "dialog" && roles.every((role) => PENDING_DIALOG_ROLES.has(role))) {
            return { pending: true };
        }
        throw failure(callPath, "is still pending", raw);
    }
    if (!allowDialog && (meta.attention.length || roles.includes("attention"))) {
        throw failure(callPath, "returned unexpected attention", raw);
    }
    const bodyIndex = roles.indexOf("body");
    const body = bodyIndex === -1 ? undefined : blocks[bodyIndex];
    if (body?.type !== "text" || typeof body.text !== "string") throw failure(callPath, "returned no primary body", raw);
    if (meta.truncated && !maxLengthSupplied) throw failure(callPath, "was truncated without maxLength", raw);
    if (roles.length !== blocks.length || roles.some((role, index) => index !== bodyIndex && !SUPPLEMENTARY_ROLES.has(role))) {
        throw failure(callPath, "returned unexpected attention or supplementary content", raw);
    }
    if (textOnly || meta.resultType === "string") return body.text;
    if (meta.resultType === "json") return JSON.parse(body.text);
    try {
        return JSON.parse(body.text);
    } catch {
        return body.text;
    }
}

function raceTimeout(promise, timeout, message, onTimeout) {
    let timer;
    return Promise.race([
        promise,
        new Promise((_, reject) => {
            timer = setTimeout(() => {
                onTimeout?.();
                reject(new Error(message));
            }, timeout);
        }),
    ]).finally(() => clearTimeout(timer));
}

/** A test reads a whole `$help`, also when an earlier test of the session read the same list; no other call gets a hint. */
const hintsFor = (path) => path?.endsWith("$help") ? "always" : "never";

export class McpClient {
    constructor(url, timeouts) {
        this.url = url;
        this.timeouts = timeouts;
        this.client = null;
        this.transport = null;
    }

    async connect({ deadline = Date.now() + this.timeouts.startup, childState } = {}) {
        let lastError;
        while (Date.now() < deadline) {
            if (childState?.exited) throw new Error(`Owned app exited before MCP readiness: ${childState.exited}`);
            try {
                const client = new Client({ name: "persephone-integration-runner", version: "1.0.0" });
                const transport = new StreamableHTTPClientTransport(new URL(this.url), { requestInit: { headers: { connection: "close" } } });
                this.client = client;
                this.transport = transport;
                const connectAttempt = client.connect(transport);
                const exitAttempt = childState?.exitPromise?.then((exit) => { throw new Error(`Owned app exited before MCP readiness: ${exit}`); });
                await raceTimeout(exitAttempt ? Promise.race([connectAttempt, exitAttempt]) : connectAttempt,
                    Math.max(1, deadline - Date.now()), "MCP startup timed out", () => this.close());
                return this;
            } catch (error) {
                lastError = error;
                await this.close();
                if (childState?.exited) throw new Error(`Owned app exited before MCP readiness: ${childState.exited}`);
                await new Promise((resolve) => setTimeout(resolve, Math.min(200, Math.max(1, deadline - Date.now()))));
            }
        }
        throw new Error(`MCP did not become ready before the startup deadline: ${lastError?.message ?? "no connection"}`);
    }

    async rawCall(path, args, { maxLength, timeout = this.timeouts.request, hints = hintsFor(path) } = {}) {
        if (!this.client) throw new Error("MCP connection is not healthy");
        const request = { hints };
        if (args !== undefined) request.args = args;
        if (path !== undefined) request.path = path;
        if (maxLength !== undefined) request.maxLength = maxLength;
        try {
            const requestCall = this.client.callTool({ name: "call", arguments: request }, undefined, { timeout });
            return await raceTimeout(requestCall, timeout, `MCP request timed out after ${timeout}ms`, () => this.close());
        } catch (error) {
            if (/timed out|closed|disconnect/i.test(String(error?.message ?? error))) await this.close();
            throw error;
        }
    }

    async call(path, args, options) {
        const result = await this.rawCall(path, args, options);
        return decodePrimary(result, path, options?.maxLength !== undefined, false, options?.dialog === true);
    }

    async callText(path, args, options) {
        const result = await this.rawCall(path, args, options);
        return decodePrimary(result, path, options?.maxLength !== undefined, true, options?.dialog === true);
    }

    async screenshot(timeout = this.timeouts.screenshot) {
        const result = await this.rawCall("window.screen.screenshot", [], { timeout });
        if (result?.isError) throw failure("window.screen.screenshot", "returned isError", rawDescription(result));
        const image = result?.content?.find((block) => block.type === "image" && typeof block.data === "string");
        if (!image) throw failure("window.screen.screenshot", "returned no image", rawDescription(result));
        return { data: image.data, mimeType: image.mimeType };
    }

    async close() {
        const client = this.client;
        const transport = this.transport;
        this.client = null;
        this.transport = null;
        await Promise.allSettled([client?.close(), transport?.close()]);
    }
}

export { raceTimeout };
