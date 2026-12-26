import type { RendererRpcServer } from "../renderer-rpc";
import type { BrowserSessionProfile } from "../../../shared/browser-session/browser-session-types";
import { codedError } from "../../../shared/coded-error";
import { appWindow } from "../window/window";
import { pages } from "../pages";
import { sessionBrowserOptions } from "./session-browser-options";

/** Opens the session URL as an ordinary browser tab in this (normal) window. */
async function openBrowserTab(url: string, profile: BrowserSessionProfile): Promise<{ pageId?: string; sameProfile: boolean }> {
    const options = sessionBrowserOptions(profile, url);
    if (profile.kind === "profile") {
        // The session's own URL, not something taken out of the focused page.
        const pageId = await pages.openUrlInBrowserTab(url, {
            ...(options.profileName ? { profileName: options.profileName } : {}),
            sourceSession: false,
        });
        return { pageId, sameProfile: true };
    }
    // Private and Tor storage is random per page, so a second page can never share the session's.
    const page = await pages.showBrowserPage(options);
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
