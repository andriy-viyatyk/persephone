import { BrowserEditor, type BrowserNewOptions } from "./BrowserEditor";
import type { PagesModel } from "../../api/pages/PagesModel";
import type { PageModel } from "../../api/pages/PageModel";
import { settings } from "../../api/settings/settings";
import { browserProfiles } from "../../api/browser-profiles";
import { ui } from "../../api/ui";
import { resolveSourceSession, type SourceSession, type SourceSessionRequest } from "../../api/pages/page-source-session";
import { t } from "../../../shared/i18n/t";

// ============================================================================
// Browser page opening — the browser-specific halves of the pages lifecycle.
//
// Lives here (not in PagesLifecycleModel) so the startup-loaded pages model
// carries no static import of the browser chunk; the lifecycle reaches these
// through `await import(...)`, keeping the browser editor lazily loaded.
// ============================================================================

export type ShowBrowserPageOptions = BrowserNewOptions;

export async function showBrowserPage(
    model: PagesModel,
    options?: ShowBrowserPageOptions,
): Promise<PageModel | undefined> {
    const result = await BrowserEditor.createNew(options ?? {});
    if ("refused" in result) {
        ui.notify(result.refused, "error");
        return;
    }
    const { editor } = result;
    const page = model.lifecycle.addPage(editor);
    if (options?.tor) startTorNavigation(editor, options.url);
    return page;
}

/** A Tor page navigates only after its Tor process is up (`createNew` skips the initial navigation for Tor). */
export function startTorNavigation(editor: BrowserEditor, url: string | undefined): void {
    if (url) editor.tor.openWhenConnected(url);
    else void editor.tor.init();
}

type OpenUrlOptions = {
    incognito?: boolean;
    profileName?: string;
    external?: boolean;
    openedByAgent?: boolean;
    tor?: boolean;
    sourceSession?: SourceSessionRequest;
};

/**
 * The one owner of "same route": where a link goes that was taken out of a private or routed page, when the caller
 * named no destination. `undefined`: it cannot be opened on that route, and the user was told.
 */
function sameRouteOptions(options: OpenUrlOptions, source: SourceSession): OpenUrlOptions | undefined {
    const openedByAgent = source.privacy === "agent";
    const agent = openedByAgent ? { openedByAgent } : {};
    if (!source.route) {
        // Content of a session-only page goes to an Incognito page.
        return source.privacy && !options.openedByAgent ? { ...options, incognito: true, ...agent } : options;
    }
    if (source.route === "tor") return { ...options, tor: true, openedByAgent };
    if (source.route === "incognito") return { ...options, incognito: true, openedByAgent };
    // A profile writes to disk, so private content never goes there.
    if (source.route.startsWith("profile:") && !source.privacy) {
        const profileName = source.route.slice("profile:".length);
        // `external` would ignore the name when it looks for an open page.
        if (browserProfiles.exists(profileName)) {
            return { ...options, profileName, external: false };
        }
    }
    ui.notify(t("browser.linkRouteUnavailable"), "warning");
    return undefined;
}

export async function openUrlInBrowserTab(
    model: PagesModel,
    url: string,
    options?: OpenUrlOptions,
): Promise<string | undefined> {
    const source = resolveSourceSession(options?.sourceSession, false, model.query.focusedPage);
    if (source && !options?.incognito && options?.profileName === undefined) {
        options = sameRouteOptions(options ?? {}, source);
        if (!options) return undefined;
    }
    const named = options?.incognito ? undefined : options?.profileName;
    // With unread settings the list is unknown: `createNew` then refuses with that reason.
    if (named && settings.routesKnown && !browserProfiles.exists(named)) {
        ui.notify(t("browser.profileMissing", { name: named }), "error");
        return undefined;
    }
    const pages = model.state.get().pages;
    const activePage = model.query.activePage;
    const activeIndex = activePage ? pages.indexOf(activePage) : -1;

    const matchesBrowser = (page: PageModel) => {
        const editor = page.mainEditor;
        if (!(editor instanceof BrowserEditor) || model.boardPageRouter.getRunPageOwner(page)) return false;
        // A page without a route takes no link: it would be lost without a message.
        const route = editor.state.get().route;
        if (route.status === "failed" && route.reason) return false;
        if (options?.tor) return editor.matches({ tor: true, openedByAgent: !!options.openedByAgent });
        if (options?.incognito) {
            return editor.matches({ incognito: true, openedByAgent: !!options.openedByAgent });
        }
        return editor.matches(options?.external || options?.profileName === undefined
            ? {}
            : { profileName: options.profileName || "" });
    };

    const addTabToPage = (index: number): string | undefined => {
        const page = pages[index];
        const editor = page.mainEditor;
        if (!(editor instanceof BrowserEditor)) return undefined;
        const tabs = editor.state.get().tabs;
        if (tabs?.length === 1 && tabs[0].url === "about:blank") {
            editor.navigation.navigate(url);
        } else {
            // Search text ("big buck bunny") must become a search URL here too, not a raw tab URL.
            editor.addTab(editor.navigation.resolveAddressInput(url) || undefined);
        }
        model.navigation.showPage(page.id);
        return page.id;
    };

    if (options?.external) {
        if (activeIndex >= 0 && matchesBrowser(pages[activeIndex])) {
            return addTabToPage(activeIndex);
        }
        for (let i = 0; i < pages.length; i++) {
            if (matchesBrowser(pages[i])) {
                return addTabToPage(i);
            }
        }
    } else {
        if (activeIndex >= 0 && matchesBrowser(pages[activeIndex])) {
            return addTabToPage(activeIndex);
        }
        for (let i = activeIndex + 1; i < pages.length; i++) {
            if (matchesBrowser(pages[i])) {
                return addTabToPage(i);
            }
        }
        for (let i = activeIndex - 1; i >= 0; i--) {
            if (matchesBrowser(pages[i])) {
                return addTabToPage(i);
            }
        }
    }

    const profileName = options?.incognito || options?.tor
        ? undefined
        : (options?.profileName ??
              settings.get("browser-default-profile")) || undefined;
    const showOptions: ShowBrowserPageOptions = {
        url,
        ...(options?.openedByAgent ? { openedByAgent: true } : {}),
        ...(options?.tor
            ? { tor: true }
            : options?.incognito
            ? { incognito: true }
            : profileName
              ? { profileName }
              : {}),
    };
    const page = await showBrowserPage(model, showOptions);
    return page?.id;
}
