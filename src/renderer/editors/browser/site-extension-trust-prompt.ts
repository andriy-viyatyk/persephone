import type { SiteExtensionRecord } from "../../api/site-extensions";
import { sameSiteExtensionHostSet, type siteExtensionTrust } from "../../api/site-extension-trust";
import { TComponentState } from "../../core/state/state";
import { sameSiteExtensionRequestRules } from "../../../shared/site-extension-request-rules";

export interface SiteExtensionTrustPromptData {
    internalTabId: string;
    documentId: number;
    id: string;
    name: string;
    host: string;
    hosts: string[];
    fetchHosts: string[];
    requestRules: SiteExtensionRecord["requestRules"];
    available: boolean;
}

export class SiteExtensionTrustPrompt {
    static from(extension: SiteExtensionRecord, tabId: string, docId: number, host: string): SiteExtensionTrustPromptData {
        return {
            internalTabId: tabId,
            documentId: docId,
            id: extension.id,
            name: extension.name,
            host,
            hosts: [...extension.hosts],
            fetchHosts: [...extension.fetchHosts],
            requestRules: extension.requestRules.map((rule) => ({ ...rule })),
            available: true,
        };
    }
}

export interface SiteExtensionTrustPromptsHost {
    activeTabId(): string;
    documentId(tabId: string): number;
}

interface SiteExtensionTrustPromptsState {
    siteExtensionTrustPrompts: SiteExtensionTrustPromptData[];
}

/** Which trust prompts are showing and which were dismissed for which document. One prompt per tab. */
export class SiteExtensionTrustPrompts {
    readonly state = new TComponentState<SiteExtensionTrustPromptsState>({ siteExtensionTrustPrompts: [] });
    private readonly dismissed = new Set<string>();

    constructor(private readonly host: SiteExtensionTrustPromptsHost) {}

    active(): SiteExtensionTrustPromptData | undefined {
        const activeTabId = this.host.activeTabId();
        return this.state.get().siteExtensionTrustPrompts.find((prompt) => prompt.internalTabId === activeTabId
            && prompt.documentId === this.host.documentId(prompt.internalTabId));
    }

    agent() {
        const prompt = this.active();
        return prompt ? {
            status: "waiting-for-user" as const,
            name: prompt.name,
            id: prompt.id,
            host: prompt.host,
            otherHosts: prompt.hosts.filter((host) => host !== prompt.host),
            fetchHosts: [...prompt.fetchHosts],
            requestRules: prompt.requestRules.map((rule) => ({ ...rule })),
        } : undefined;
    }

    find(tabId: string, documentId: number): SiteExtensionTrustPromptData | undefined {
        return this.state.get().siteExtensionTrustPrompts.find((item) => item.internalTabId === tabId && item.documentId === documentId);
    }

    set(prompt: SiteExtensionTrustPromptData): void {
        this.state.update((state) => {
            state.siteExtensionTrustPrompts = state.siteExtensionTrustPrompts.filter((item) => item.internalTabId !== prompt.internalTabId);
            state.siteExtensionTrustPrompts.push(prompt);
        });
    }

    clear(tabId: string, documentId?: number): void {
        this.state.update((state) => {
            state.siteExtensionTrustPrompts = state.siteExtensionTrustPrompts.filter((item) =>
                item.internalTabId !== tabId || (documentId !== undefined && item.documentId !== documentId));
        });
    }

    /** Shows the prompt unless the user dismissed it for this document. */
    show(tabId: string, documentId: number, extension: SiteExtensionRecord, host: string): void {
        if (this.isDismissed(tabId, documentId)) return;
        this.set(SiteExtensionTrustPrompt.from(extension, tabId, documentId, host));
    }

    isDismissed(tabId: string, documentId: number): boolean {
        return this.dismissed.has(`${tabId}:${documentId}`);
    }

    dismiss(tabId: string, documentId: number): void {
        this.dismissed.add(`${tabId}:${documentId}`);
        this.clear(tabId, documentId);
    }

    /** Navigation: the tab's prompt and its dismissals belong to the old document. */
    forgetTab(tabId: string): void {
        this.clear(tabId);
        for (const key of this.dismissed) {
            if (key.startsWith(`${tabId}:`)) this.dismissed.delete(key);
        }
    }

    /** Drops prompts whose grant now covers exactly the hosts the prompt asked about. */
    refresh(snapshot: typeof siteExtensionTrust.snapshot): void {
        this.state.update((state) => {
            state.siteExtensionTrustPrompts = state.siteExtensionTrustPrompts.filter((prompt) => {
                const grant = snapshot[prompt.id];
                return !grant || !sameSiteExtensionHostSet(grant.hosts, prompt.hosts)
                    || !sameSiteExtensionHostSet(grant.fetchHosts, prompt.fetchHosts)
                    || !sameSiteExtensionRequestRules(grant.requestRules, prompt.requestRules);
            });
        });
    }

    dispose(): void {
        this.dismissed.clear();
    }
}
