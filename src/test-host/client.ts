import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { errMessage } from "../shared/utils.js";
import { formatStep } from "./step-format.js";
import { readCallMeta, type CallBlockRole, type ICallMeta } from "../shared/mcp-result-type.js";
import { runnerCallMaxLength } from "./model-call-options.js";
import type { CallOptions } from "./app-proxy.js";
import { classifyAttention, classifyAttentionItems, EnvironmentStopError, UnexpectedAttentionError } from "./attention-policy.js";
import { sensitiveKindOfPath, summarizeSensitive } from "../shared/ai-vision-call-policy.js";
import { StorageStateRedactor } from "./storage-state-redaction.js";
import { CONNECT_RETRY_MAX_MS, PENDING_FOLLOW_MARGIN_MS } from "./timeouts.js";
import { describeExit, untilAppExit, type AppProcess } from "./app-exit.js";

export interface Timeouts { startup: number; request: number; wait: number; poll: number; shutdown: number; scale: number; cleanup: number; screenshot: number; secondInstance: number; }
export interface McpImage { mimeType: string; data: string; }
/** `CallOptions` plus the window the runner routes to (attention in another window stops the run). */
export interface ClientCallOptions extends CallOptions { testWindowIndex?: number }
type RawCallResult = { isError?: boolean; content?: ContentBlock[]; _meta?: Record<string, unknown> };
interface IDecodeRequest { path?: string; args?: unknown; maxLength?: number; allowDialog: boolean; textOnly: boolean; testWindowIndex?: number }

/** Roles that may accompany the body of a structured reply without being "unexpected supplementary content". */
const SUPPLEMENTARY_ROLES: ReadonlySet<CallBlockRole> = new Set(["attention", "events", "truncated", "tip", "warning", "hint"]);
/** What a still-pending dialog reply may consist of when the caller expects the dialog. */
const PENDING_DIALOG_ROLES: ReadonlySet<CallBlockRole> = new Set(["pending", "attention", "events"]);

/**
 * The ai-vision resolver's `No item <key> in "<path>".` (and older builds' read of undefined) for a path that
 * does not exist, such as `dialogs[0]` with no dialog open. The single text match; the resolver offers no code yet.
 */
export function isNoItemError(error: unknown): boolean {
    const message = errMessage(error);
    return /\bNo item \S+ in "[^"]*"\./.test(message) || message.includes("Cannot read properties of undefined (reading 'title')");
}
export class McpClient {
    private client?: Client;
    private transport?: StreamableHTTPClientTransport;
    private redactor?: StorageStateRedactor;
    constructor(private readonly url: string, readonly timeouts: Timeouts, private readonly child?: AppProcess) {}
    setStorageStateRedactor(redactor: StorageStateRedactor): void { this.redactor = redactor; }
    async connect(): Promise<void> {
        const deadline = Date.now() + this.timeouts.startup;
        let lastError: unknown;
        while (Date.now() < deadline) {
            if (this.child?.exited !== undefined) throw new Error(`Owned app exited before MCP readiness: ${describeExit(this.child.exited)}`);
            try {
                const client = new Client({ name: "persephone-test-runner", version: "1.0.0" });
                const transport = new StreamableHTTPClientTransport(new URL(this.url));
                this.client = client; this.transport = transport;
                const connection = client.connect(transport);
                const remaining = Math.max(1, deadline - Date.now());
                let timer: ReturnType<typeof setTimeout> | undefined;
                const timeout = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("MCP startup timed out.")), remaining); });
                const attempts: Promise<unknown>[] = [connection, timeout];
                const child = this.child;
                if (child) attempts.push(child.exit.then(() => { throw new Error(`Owned app exited before MCP readiness: ${describeExit(child.exited)}`); }));
                try { await Promise.race(attempts); }
                finally { if (timer) clearTimeout(timer); }
                return;
            } catch (error) { lastError = error; await this.close(); await new Promise((resolve) => setTimeout(resolve, Math.min(this.timeouts.poll, CONNECT_RETRY_MAX_MS))); }
        }
        throw new Error(`MCP did not become ready: ${errMessage(lastError)}`);
    }
    async call(path?: string, args?: unknown, options: ClientCallOptions = {}): Promise<unknown> {
        const result = await this.finalCall(path, args, { timeout: options.timeout ?? this.timeouts.request, maxLength: runnerCallMaxLength(options.maxLength), allowNavigation: options.allowNavigation ?? false, hints: "never" });
        return this.decode(result, { path, args, maxLength: options.maxLength, allowDialog: options.dialog ?? false, textOnly: false, testWindowIndex: options.testWindowIndex });
    }
    async callText(path?: string, args?: unknown, options: ClientCallOptions = {}): Promise<string> {
        const result = await this.finalCall(path, args, { timeout: options.timeout ?? this.timeouts.request, maxLength: runnerCallMaxLength(options.maxLength), allowNavigation: options.allowNavigation ?? false, hints: "never" });
        return this.decode(result, { path, args, maxLength: options.maxLength, allowDialog: options.dialog ?? false, textOnly: true, testWindowIndex: options.testWindowIndex }) as string;
    }
    /** Assigns `value` to the writable property named by `path` (the `call` tool's `value` field). */
    async set(path: string, value: unknown, options: { timeout?: number; testWindowIndex?: number } = {}): Promise<unknown> {
        const result = await this.finalCall(path, undefined, { timeout: options.timeout ?? this.timeouts.request, maxLength: runnerCallMaxLength(undefined), hints: "never", value });
        return this.decode(result, { path, args: { value }, allowDialog: false, textOnly: false, testWindowIndex: options.testWindowIndex });
    }
    async rawCall(path?: string, args?: unknown, options: { timeout?: number; maxLength?: number; allowNavigation?: boolean; hints?: "always" | "never"; value?: unknown } = {}): Promise<{ isError?: boolean; content?: ContentBlock[]; _meta?: Record<string, unknown> }> {
        // The crash check comes first: a stop closes the client of a dead app, and later calls must still say so.
        return untilAppExit(this.child, () => formatStep("call", path, args, this.redactor), async () => {
            if (!this.client) throw new Error("MCP connection is not healthy.");
            const request: Record<string, unknown> = { hints: options.hints ?? "never" };
            if (path !== undefined) request.path = path;
            if (args !== undefined) request.args = args;
            if ("value" in options) request.value = options.value;
            if (options.maxLength !== undefined) request.maxLength = options.maxLength;
            if (options.allowNavigation !== undefined) request.allowNavigation = options.allowNavigation;
            return await this.client.callTool({ name: "call", arguments: request }, undefined, { timeout: options.timeout ?? this.timeouts.request }) as { isError?: boolean; content?: ContentBlock[]; _meta?: Record<string, unknown> };
        });
    }
    /** `rawCall`, then `script.result` while the app answers "still running" without attention and the call's timeout lasts. Never repeats the call. */
    private async finalCall(path: string | undefined, args: unknown, options: NonNullable<Parameters<McpClient["rawCall"]>[2]>): Promise<RawCallResult> {
        const deadline = Date.now() + (options.timeout ?? this.timeouts.request);
        const prefix = /^windows\[\d+\]\./.exec(path ?? "")?.[0] ?? "";
        let reply = await this.rawCall(path, args, options);
        for (;;) {
            const { pending, attention } = readCallMeta(reply._meta);
            const remaining = deadline - Date.now();
            if (pending?.reason !== "running" || !pending.runId || attention.length || remaining <= PENDING_FOLLOW_MARGIN_MS) return reply;
            reply = await this.rawCall(`${prefix}script.result`,
                [pending.runId, { timeoutMs: remaining - PENDING_FOLLOW_MARGIN_MS }],
                { timeout: remaining, maxLength: options.maxLength, hints: "never" });
        }
    }
    async listTools(): Promise<unknown> {
        return untilAppExit(this.child, () => "listTools", async () => {
            if (!this.client) throw new Error("MCP connection is not healthy.");
            return this.client.listTools(undefined, { timeout: this.timeouts.request });
        });
    }
    async image(path: string, args?: unknown, timeout = this.timeouts.request): Promise<McpImage | undefined> {
        const result = await this.finalCall(path, args, { timeout }) as { isError?: boolean; content?: ContentBlock[] };
        if (result.isError) throw this.serverError(path, args, result.content ?? []);
        const image = result.content?.find((block): block is ContentBlock & { type: "image"; mimeType: string; data: string } =>
            block.type === "image" && typeof block.mimeType === "string" && typeof block.data === "string");
        return image ? { mimeType: image.mimeType, data: image.data } : undefined;
    }
    private decode(result: RawCallResult, request: IDecodeRequest): unknown {
        const meta = readCallMeta(result._meta);
        const { path, args } = request;
        const blocks = result.content ?? [];
        if (result.isError) throw this.serverError(path, args, blocks, meta.errorCode);
        const raw = this.safeReply(path, blocks);
        if (!blocks.length) throw new Error(`${formatStep("call", path, args)} returned no content blocks. Raw reply: ${raw}`);
        return meta.structured ? this.decodeStructured(blocks, meta, raw, request) : this.decodeLegacyProse(blocks, meta, raw, request);
    }
    /** Reads the reply from the app's structured `_meta` (`persephone/blocks` and friends); no prose is parsed. */
    private decodeStructured(blocks: ContentBlock[], meta: ICallMeta, raw: string, request: IDecodeRequest): unknown {
        const { path, args, maxLength, allowDialog, textOnly, testWindowIndex } = request;
        const roles = meta.blocks ?? [];
        const step = () => formatStep("call", path, args, this.redactor);
        const classifyAttentionMeta = () => {
            const classification = classifyAttentionItems(meta.attention, path, testWindowIndex);
            if (classification.origin === "outside") throw new EnvironmentStopError(classification.cause);
            return { origin: classification.origin, cause: classification.cause };
        };
        if (meta.pending) {
            const dialog = meta.pending.kind === "dialog" || meta.pending.reason === "dialog";
            if (allowDialog && dialog && roles.every((role) => PENDING_DIALOG_ROLES.has(role) || role === "marker")) {
                if (meta.attention.length) classifyAttentionMeta();
                return { pending: true };
            }
            throw new Error(`${step()} is still pending. Raw reply: ${raw}`);
        }
        if (meta.attention.length || roles.includes("attention")) {
            const classification = classifyAttentionMeta();
            if (!allowDialog) throw new UnexpectedAttentionError(`${classification.cause}\n${step()} returned unexpected attention. Raw reply: ${raw}`, classification.origin);
        }
        const bodyIndex = roles.indexOf("body");
        const bodyBlock = blocks[bodyIndex];
        const body = bodyIndex !== -1 && isTextBlock(bodyBlock) ? bodyBlock.text : undefined;
        if (body === undefined) throw new Error(`${step()} returned no valid text body. Raw reply: ${raw}`);
        if (meta.truncated !== undefined) {
            if (maxLength !== undefined && sensitiveKindOfPath(path) === "storage-state")
                throw new Error(`${step()} storageState reply exceeded maxLength ${maxLength}; raise it.`);
            if (maxLength === undefined) throw new Error(`${step()} was truncated without maxLength. Raw reply: ${raw}`);
        }
        if (roles.some((role, index) => index !== bodyIndex && !SUPPLEMENTARY_ROLES.has(role)) || roles.length !== blocks.length)
            throw new Error(`${step()} returned unexpected supplementary content. Raw reply: ${raw}`);
        if (textOnly) return body;
        if (meta.resultType === "string") return body;
        if (meta.resultType === "json") return JSON.parse(body);
        try { return JSON.parse(body); } catch { return body; }
    }
    /** Older apps (`--attach` to an older install) write no `persephone/blocks`: read the agent-facing prose. */
    private decodeLegacyProse(blocks: ContentBlock[], meta: ICallMeta, raw: string, request: IDecodeRequest): unknown {
        const { path, args, maxLength, allowDialog, textOnly, testWindowIndex } = request;
        const pendingIndex = blocks.findIndex((block) => isTextBlock(block) && block.text.startsWith("Pending:"));
        if (pendingIndex !== -1) {
            if (allowDialog && pendingIndex === 0 && isTextBlock(blocks[0]) && blocks[0].text === "Pending: the action is waiting on a dialog. Answer it, then re-read state.") {
                let index = 1;
                if (startsWithText(blocks[index], "Attention:")) {
                    const classification = classifyAttention((blocks[index] as { text: string }).text, path, testWindowIndex);
                    if (classification.origin === "outside") throw new EnvironmentStopError(classification.cause);
                    index++;
                }
                if (startsWithText(blocks[index], "--- events ---")) index++;
                if (index === blocks.length) return { pending: true };
            }
            throw new Error(`${formatStep("call", path, args, this.redactor)} is still pending. Raw reply: ${raw}`);
        }
        let index = 0;
        if (startsWithText(blocks[index], "Attention:")) {
            const classification = classifyAttention((blocks[index] as { text: string }).text, path, testWindowIndex);
            if (classification.origin === "outside") throw new EnvironmentStopError(classification.cause);
            if (!allowDialog) throw new UnexpectedAttentionError(`${classification.cause}\n${formatStep("call", path, args, this.redactor)} returned unexpected attention. Raw reply: ${raw}`, classification.origin);
            index++;
        }
        if (startsWithText(blocks[index], "--- events ---")) index++;
        const first = blocks[index++];
        const body = isTextBlock(first) ? first.text : undefined;
        // A failed call always sets isError (handled above). A successful string result that merely
        // starts with "Error: " (e.g. a page returning String(error)) is a value, not a failure.
        if (body === undefined) throw new Error(`${formatStep("call", path, args, this.redactor)} returned no valid text body. Raw reply: ${raw}`);
        if (startsWithText(blocks[index], "[truncated:")) {
            index++;
            if (maxLength !== undefined && sensitiveKindOfPath(path) === "storage-state")
                throw new Error(`${formatStep("call", path, args, this.redactor)} storageState reply exceeded maxLength ${maxLength}; raise it.`);
            if (maxLength === undefined) throw new Error(`${formatStep("call", path, args, this.redactor)} was truncated without maxLength. Raw reply: ${raw}`);
        }
        for (const prefix of ["--- tip (", "Warning: ", "--- hint ("]) if (startsWithText(blocks[index], prefix)) index++;
        if (index !== blocks.length) throw new Error(`${formatStep("call", path, args, this.redactor)} returned unexpected supplementary content. Raw reply: ${raw}`);
        if (textOnly) return body;
        if (meta.resultType === "string") return body;
        if (meta.resultType === "json") return JSON.parse(body);
        try { return JSON.parse(body); } catch { return body; }
    }
    private serverError(path: string | undefined, args: unknown, blocks: ContentBlock[], errorCode?: string): Error {
        // App-side errors of the sensitive members never echo values; the run redactor still scrubs any registered
        // state value from the text. Without a redactor a sensitive member's error text is withheld.
        const rawText = blocks.filter(isTextBlock).map((block) => block.text).join("\n");
        const text = this.redactor ? this.redactor.scrub(rawText)
            : sensitiveKindOfPath(path) ? "Sensitive browser operation failed." : rawText;
        const metadata = blocks.filter((block) => !isTextBlock(block));
        const readableMetadata = metadata.length && !sensitiveKindOfPath(path) ? `\nNon-text content: ${this.readableBlocks(metadata)}` : "";
        let errorText = text || "MCP returned an error without text content.";
        if (/ is not a member of [^.]+\./.test(errorText) && !/Did you mean/.test(errorText)) {
            const resolved = /\(resolved up to "(.*)"\)/.exec(errorText)?.[1];
            const helpPath = resolved ? `${resolved}.$help` : "$help";
            errorText += `\nList members: ctx.call(${JSON.stringify(helpPath)})`;
        }
        if (/ is not a member of page:[^.]+\./.test(errorText)) {
            errorText += "\nIf the member exists on the exposed model, add it to aiVision.members.";
        }
        const error = new Error(`${formatStep("call", path, args, this.redactor)}\n${errorText}${readableMetadata}`);
        // The structured `persephone/error` code first; an older app's coded line reads `Error [<code>]: <message>`.
        const code = errorCode ?? /^Error \[([^\]\s]+)\]: /m.exec(text)?.[1];
        return code ? Object.assign(error, { code }) : error;
    }
    private readableBlocks(blocks: ContentBlock[]): string {
        try { return JSON.stringify(blocks); } catch (error) { return errMessage(error, "MCP reply could not be serialized."); }
    }
    private safeReply(path: string | undefined, blocks: ContentBlock[]): string {
        const kind = sensitiveKindOfPath(path);
        if (kind) return summarizeSensitive(kind, "value", blocks);
        return this.redactor?.scrub(this.readableBlocks(blocks)) ?? this.readableBlocks(blocks);
    }
    async close(): Promise<void> {
        const client = this.client; const transport = this.transport;
        this.client = undefined; this.transport = undefined;
        await Promise.allSettled([client?.close(), transport?.close()]);
    }
}

type ContentBlock = { type: "text"; text: string; [key: string]: unknown } | { type: string; [key: string]: unknown };
function isTextBlock(block: ContentBlock | undefined): block is { type: "text"; text: string; [key: string]: unknown } {
    return block?.type === "text" && typeof block.text === "string";
}

function startsWithText(block: ContentBlock | undefined, prefix: string): boolean {
    return isTextBlock(block) && block.text.startsWith(prefix);
}
