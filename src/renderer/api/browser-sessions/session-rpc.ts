import type { RendererRpcServer } from "../renderer-rpc";
import type { BrowserSessionProfile } from "../../../shared/browser-session/browser-session-types";
import { codedError } from "../../../shared/coded-error";
import { appWindow } from "../window";
import { pages } from "../pages";
import { settings } from "../settings";

/** Opens the session URL as an ordinary browser tab in this (normal) window. */
async function openBrowserTab(url: string, profile: BrowserSessionProfile): Promise<{ pageId?: string; sameProfile: boolean }> {
    if (profile.kind === "profile") {
        const profileName = profile.name ?? (settings.get("browser-default-profile") || undefined);
        const pageId = await pages.openUrlInBrowserTab(url, profileName ? { profileName } : undefined);
        return { pageId, sameProfile: true };
    }
    // Private and Tor storage is random per page, so a second page can never share the session's.
    const page = await pages.showBrowserPage(profile.kind === "private" ? { incognito: true, url } : { tor: true, url });
    return { pageId: page?.id, sameProfile: false };
}

export function registerBrowserSessionRpc(server: RendererRpcServer): void {
    server.register("browserSessionOpenBrowserTab", ({ url, profile }) => openBrowserTab(url, profile));
    server.register("browserSessionOpenPage", async ({ url, profile }): Promise<null> => {
        const { openSessionPage } = await import("../../editors/browser/session/open-session-page");
        await openSessionPage(url, profile);
        return null;
    });
    server.register("browserSessionAttachScript", async ({ hosts, name }): Promise<null> => {
        if (!appWindow.isSessionMode) throw codedError("method-not-found", "Not a browser-session window.");
        const { attachSessionScript } = await import("../../editors/browser/session/session-site-script");
        await attachSessionScript(hosts, name);
        return null;
    });
    server.register("browserSessionCallApp", async ({ method, args }, signal) => {
        if (!appWindow.isSessionMode) throw codedError("method-not-found", "Not a browser-session window.");
        const { callSessionApp } = await import("../../editors/browser/session/session-site-script");
        return callSessionApp(method, args, signal);
    });
    server.register("browserSessionDispose", async (): Promise<null> => {
        const { disposeSessionPage } = await import("../../editors/browser/session/open-session-page");
        await disposeSessionPage();
        return null;
    });
}
