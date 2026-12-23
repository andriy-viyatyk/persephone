import { SerialQueue } from "../../../shared/serial-queue";
import type { SiteExtensionRequestRule } from "../../../shared/site-extension-request-rules";
import { api } from "../../../ipc/renderer/api";
import { settings } from "../settings/settings";
import { siteExtensionStore } from "./site-extensions";
import { siteExtensionTrust } from "./site-extension-trust";

class SiteExtensionRequestRulesPublisher {
    private readonly queue = new SerialQueue();
    private initialization: Promise<void> | undefined;
    private firstPublication: Promise<void> | undefined;

    start(): Promise<void> {
        this.initialization ??= this.initialize();
        return this.initialization;
    }

    async ready(): Promise<void> {
        await this.start();
        await this.firstPublication;
    }

    publish(snapshot?: Record<string, SiteExtensionRequestRule[]>): Promise<void> {
        const publication = this.queue.run(async () => {
            const current = snapshot ?? await siteExtensionStore.activeRequestRulesSnapshot();
            await api.publishSiteExtensionRequestRules(current);
        });
        this.firstPublication ??= publication;
        return publication;
    }

    private async initialize(): Promise<void> {
        await settings.wait();
        await siteExtensionStore.getRoot();
        await siteExtensionTrust.load();
        siteExtensionStore.setRequestRulesPublisher((snapshot) => this.publish(snapshot));
        siteExtensionTrust.setRequestRulesPublisher(() => this.publish());
        siteExtensionTrust.subscribeSnapshot(() => {
            void this.publish().catch((error: unknown) => {
                console.error("Site-extension request-rule publication failed after a trust update.", error);
            });
        });
        settings.watch("site-extensions.path", () => {
            void this.publish().catch((error: unknown) => {
                console.error("Site-extension request-rule publication failed after a folder change.", error);
            });
        });
        await this.publish();
    }
}

const publisher = new SiteExtensionRequestRulesPublisher();
export function startSiteExtensionRequestRules(): Promise<void> { return publisher.start(); }
export function requestRulesReady(): Promise<void> { return publisher.ready(); }
