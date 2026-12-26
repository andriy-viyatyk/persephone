import type { IProvider, IProviderDescriptor, IProviderStat } from "../../api/types/io.provider";
import { mnemeConnection } from "../../api/mneme/mneme-connection";
import { mnemeClient } from "../../api/mneme/mneme-client";
import { SourceWaitingError } from "../source-errors";
import { mnemeResourceUri, toMnemeHref } from "../../../shared/mneme-link";

/**
 * MnemeProvider — reads/writes Mneme wiki documents over MCP.
 *
 * Reads the whole document (including YAML frontmatter) via `resources/read`.
 * Writes go through `write` for text/markdown (indexed) and `upload`
 * for binary attachments (base64, not indexed) — `writeBinary` picks by content.
 * Live-refresh rides the shared connection's resource subscriptions
 * (`mnemeConnection`). `path` is the `{root}/{path}` address, `sourceUrl` the
 * encoded link and the resource URI the server's raw form (`shared/mneme-link`).
 *
 * Self-echo is intentionally NOT suppressed — like `FileProvider`, a write
 * triggers the watcher and the editor re-reads identical content (a no-op).
 */
export class MnemeProvider implements IProvider {
    readonly type = "mneme";
    readonly restorable = true;
    readonly writable = true;
    readonly sourceUrl: string;
    readonly displayName: string;

    constructor(private readonly path: string) {
        this.sourceUrl = toMnemeHref(path);
        this.displayName = path;
    }

    private get uri(): string {
        return mnemeResourceUri(this.path);
    }

    private requireClient() {
        const client = mnemeConnection.getClient();
        if (!client) throw new SourceWaitingError("Mneme is not connected");
        return client;
    }

    /** The stamp by which a change is seen before a save. Throws when Mneme cannot answer. */
    async stat(options?: { signal?: AbortSignal }): Promise<IProviderStat> {
        const stat = await mnemeClient.stat(this.requireClient(), this.path, options?.signal);
        return stat.exists && !stat.isDir ? { exists: true, size: stat.size, mtime: stat.mtime } : { exists: false };
    }

    async readBinary(): Promise<Buffer> {
        const result = await mnemeClient.readResource(this.requireClient(), this.uri);
        const first = result.contents?.[0] as { text?: string; blob?: string } | undefined;
        if (first?.text !== undefined) {
            return Buffer.from(first.text, "utf8");
        }
        if (first?.blob !== undefined) {
            return Buffer.from(first.blob, "base64");
        }
        return Buffer.from("");
    }

    async writeBinary(data: Buffer): Promise<void> {
        const client = this.requireClient();
        if (looksBinary(data)) {
            // Binary attachment (image/PDF/diagram) → upload (base64; not indexed).
            await mnemeClient.upload(client, this.path, data.toString("base64"));
        } else {
            // Text/markdown → write (whole-file UTF-8; indexed synchronously).
            await mnemeClient.write(client, this.path, data.toString("utf8"));
        }
    }

    watch(callback: (event: string) => void): () => void {
        return mnemeConnection.subscribe(this.uri, () => callback("change"));
    }

    toDescriptor(): IProviderDescriptor {
        return {
            type: "mneme",
            config: { path: this.path },
        };
    }
}

/** A NUL byte or invalid UTF-8 ⇒ treat as binary (mirrors the Rust `decode_text`). */
function looksBinary(data: Buffer): boolean {
    if (data.includes(0)) return true;
    try {
        new TextDecoder("utf-8", { fatal: true }).decode(data);
        return false;
    } catch {
        return true;
    }
}
