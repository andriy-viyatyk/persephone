import { agentMayAccessBrowserPage, privateBrowserRefusal } from "./agent-access";
import { codedError } from "../../../shared/coded-error";
import type { BrowserEditor } from "./BrowserEditor";
import type { IAiVisionDescriptor, IAiVisible } from "ai-vision";
import { callSensitivePolicy, toAgentMember, type IPersephoneAiMember } from "../../../shared/ai-vision-call-policy";

export type StorageArea = "local" | "session";

const MEMBERS: readonly IPersephoneAiMember[] = [
    { name: "clear", kind: "method", signature: "clear(options?: { prefix, area: 'local' | 'session' })", summary: "Clear the area (default local), or only the keys starting with prefix." },
    { name: "set", kind: "method", signature: "set(key, value: string, options?: { area: 'local' | 'session' })", summary: "Set a string value (area defaults to local).", sensitive: callSensitivePolicy("storage.set") },
];

export class BrowserStorageFacade implements IAiVisible {
    constructor(private readonly model: BrowserEditor) {}

    get aiVision(): IAiVisionDescriptor {
        return { kind: "BrowserStorage", summary: "The page's local and session storage.", members: MEMBERS.map(toAgentMember), summarize: () => ({ kind: "BrowserStorage" }) };
    }

    async clear(options: { prefix?: string; area?: StorageArea } = {}): Promise<void> {
        const { area, prefix } = validateOptions(options);
        this.requireAccess();
        const expression = prefix === undefined
            ? `window.${area}Storage.clear()`
            : `(() => { const store = window.${area}Storage; for (const key of Object.keys(store)) if (key.startsWith(${JSON.stringify(prefix)})) store.removeItem(key); })()`;
        try { await this.model.target.cdp().evaluate(expression); }
        catch { throw new Error("Could not update browser storage."); }
    }

    async set(key: string, value: string, options: { area?: StorageArea } = {}): Promise<void> {
        if (typeof key !== "string" || typeof value !== "string") throw new TypeError("storage.set(key, value) requires string keys and values.");
        const { area } = validateOptions(options);
        this.requireAccess();
        try { await this.model.target.cdp().evaluate(`window.${area}Storage.setItem(${JSON.stringify(key)}, ${JSON.stringify(value)})`); }
        catch { throw new Error("Could not update browser storage."); }
    }

    private requireAccess(): void {
        const state = this.model.state.get();
        if (!agentMayAccessBrowserPage(state)) throw codedError("private-page", privateBrowserRefusal(state));
    }
}

function validateOptions(value: unknown): { area: StorageArea; prefix?: string } {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("Storage options must be an object.");
    const options = value as Record<string, unknown>;
    if (options.area !== undefined && options.area !== "local" && options.area !== "session") throw new TypeError("Storage area must be local or session.");
    if (options.prefix !== undefined && typeof options.prefix !== "string") throw new TypeError("Storage prefix must be a string.");
    return { area: (options.area as StorageArea | undefined) ?? "local", ...(options.prefix !== undefined ? { prefix: options.prefix as string } : {}) };
}
