import type { BrowserEditor } from "../../../editors/browser/BrowserEditor";
import type { IAiVisionDescriptor, IAiVisible } from "ai-vision";
import { callSensitivePolicy } from "../../../../shared/ai-vision-call-policy";
import { declareRefusedChild } from "../../../../shared/ai-vision-refused-help";
import { browserTierTable, toBrowserAgentMember, type IBrowserAiMember } from "./browser-member-tier";

export type StorageArea = "local" | "session";

const MEMBERS = [
    { name: "clear", kind: "method", tier: "page", signature: "clear(options?: { prefix, area: 'local' | 'session' })", summary: "Clear the area (default local), or only the keys starting with prefix." },
    { name: "set", kind: "method", tier: "page", signature: "set(key, value: string, options?: { area: 'local' | 'session' })", summary: "Set a string value (area defaults to local).", sensitive: callSensitivePolicy("storage.set") },
] as const satisfies readonly IBrowserAiMember[];
const TIERS = browserTierTable("BrowserStorageFacade", MEMBERS);
type StorageMemberName = (typeof MEMBERS)[number]["name"];

const DESCRIPTION = { kind: "BrowserStorage", summary: "The page's local and session storage.", help: "Acts on the current document only, like evaluate(); no test power needed." };
// Readable while the page is refused, and below editors["browser-view"].
declareRefusedChild("BrowserEditor.storage", () => ({ ...DESCRIPTION, members: MEMBERS.map(toBrowserAgentMember) }));

export class BrowserStorageFacade implements IAiVisible {
    constructor(private readonly model: BrowserEditor) {}

    get aiVision(): IAiVisionDescriptor {
        return { ...DESCRIPTION, members: MEMBERS.map(toBrowserAgentMember), summarize: () => ({ kind: DESCRIPTION.kind }) };
    }

    async clear(options: { prefix?: string; area?: StorageArea } = {}): Promise<void> {
        const { area, prefix } = validateOptions(options);
        this.requireTier("clear");
        const expression = prefix === undefined
            ? `window.${area}Storage.clear()`
            : `(() => { const store = window.${area}Storage; for (const key of Object.keys(store)) if (key.startsWith(${JSON.stringify(prefix)})) store.removeItem(key); })()`;
        try { await this.model.target.cdp().evaluate(expression); }
        catch { throw new Error("Could not update browser storage."); }
    }

    async set(key: string, value: string, options: { area?: StorageArea } = {}): Promise<void> {
        if (typeof key !== "string" || typeof value !== "string") throw new TypeError("storage.set(key, value) requires string keys and values.");
        const { area } = validateOptions(options);
        this.requireTier("set");
        try { await this.model.target.cdp().evaluate(`window.${area}Storage.setItem(${JSON.stringify(key)}, ${JSON.stringify(value)})`); }
        catch { throw new Error("Could not update browser storage."); }
    }

    private requireTier(member: StorageMemberName): void {
        TIERS.require(this.model.agentGate, member);
    }
}

function validateOptions(value: unknown): { area: StorageArea; prefix?: string } {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("Storage options must be an object.");
    const options = value as Record<string, unknown>;
    if (options.area !== undefined && options.area !== "local" && options.area !== "session") throw new TypeError("Storage area must be local or session.");
    if (options.prefix !== undefined && typeof options.prefix !== "string") throw new TypeError("Storage prefix must be a string.");
    return { area: (options.area as StorageArea | undefined) ?? "local", ...(options.prefix !== undefined ? { prefix: options.prefix as string } : {}) };
}
