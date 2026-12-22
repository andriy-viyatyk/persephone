import http from "node:http";
import { MCP_URL } from "../../lib/config.mjs";

// A pause between pieces, so the reader receives them as separate chunks.
const PIECE_DELAY_MS = 20;

/** About `count` evenly spread offsets, each moved forward to a UTF-8 continuation byte. */
export function cutInsideCharacters(buffer, count) {
    const offsets = new Set();
    for (let index = 1; index <= count; index += 1) {
        let offset = Math.floor((buffer.length * index) / (count + 1));
        while (offset < buffer.length && (buffer[offset] & 0xC0) !== 0x80) offset += 1;
        if (offset > 0 && offset < buffer.length) offsets.add(offset);
    }
    return [...offsets];
}

export async function writeSplit(stream, buffer, offsets) {
    let start = 0;
    for (const end of [...offsets, buffer.length]) {
        stream.write(buffer.subarray(start, end));
        start = end;
        await new Promise((resolve) => setTimeout(resolve, PIECE_DELAY_MS));
    }
}

function send(method, headers, write) {
    return new Promise((resolve, reject) => {
        const request = http.request(MCP_URL, { method, headers }, (response) => {
            response.setEncoding("utf8");
            let body = "";
            response.on("data", (chunk) => { body += chunk; });
            response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body }));
            response.on("error", reject);
        });
        request.on("error", reject);
        request.setNoDelay(true);
        write(request).then(() => request.end()).catch(reject);
    });
}

function reply(response, id) {
    const messages = String(response.headers["content-type"]).includes("text/event-stream")
        ? response.body.split("\n").filter((line) => line.startsWith("data:")).map((line) => JSON.parse(line.slice(5)))
        : [JSON.parse(response.body)];
    const message = messages.find((entry) => entry.id === id);
    if (!message || message.error || message.result?.isError) {
        throw new Error(`Raw MCP request failed: ${response.status} ${response.body.slice(0, 2000)}`);
    }
    return message.result;
}

/** POSTs a body as-is, without a session, and returns the status and the reply text. */
export function postRaw(text) {
    const body = Buffer.from(text, "utf8");
    return send("POST", {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "Content-Length": body.length,
    }, async (request) => { request.write(body); });
}

/** A minimal MCP client whose `tools/call` bodies arrive cut inside characters. */
export async function rawMcp() {
    const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
    const post = (message, cuts = 0) => {
        const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }), "utf8");
        return send("POST", { ...headers, "Content-Length": body.length },
            (request) => writeSplit(request, body, cuts ? cutInsideCharacters(body, cuts) : []));
    };
    const initialized = await post({ id: 1, method: "initialize", params: {
        protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "persephone-split-write", version: "1.0.0" },
    } });
    reply(initialized, 1);
    headers["mcp-session-id"] = initialized.headers["mcp-session-id"];
    await post({ method: "notifications/initialized" });
    let id = 1;
    return {
        async callTool(args, cuts) {
            id += 1;
            return reply(await post({ id, method: "tools/call", params: { name: "call", arguments: args } }, cuts), id);
        },
        close: () => send("DELETE", headers, async () => {}),
    };
}
