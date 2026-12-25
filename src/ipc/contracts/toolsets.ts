import type { EventObject } from "./event-object";

export interface ToolsetTrustSnapshot { revision: number; paths: string[] }

export interface ToolsetsApi {
    getToolsetTrust: () => Promise<ToolsetTrustSnapshot>;
    trustToolset: (root: string) => Promise<ToolsetTrustSnapshot>;
    untrustToolset: (root: string) => Promise<ToolsetTrustSnapshot>;
}

export interface ToolsetsEvents {
    eToolsetTrustChanged: EventObject<ToolsetTrustSnapshot>;
}
