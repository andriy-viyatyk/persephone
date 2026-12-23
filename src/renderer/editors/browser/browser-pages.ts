import { BrowserEditor, type BrowserNewOptions } from "./BrowserEditor";
import type { PagesModel } from "../../api/pages/PagesModel";
import type { PageModel } from "../../api/pages/PageModel";
import { settings } from "../../api/settings/settings";
import { ui } from "../../api/ui";
import { resolveSessionPrivacy, type SessionPrivacyRequest } from "../../api/pages/page-session-privacy";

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
    void editor.tor.init().then((result) => {
        if (result.success && url) editor.navigation.navigate(url);
    });
}

export async function openUrlInBrowserTab(
    model: PagesModel,
    url: string,
    options?: {
        incognito?: boolean;
        profileName?: string;
        external?: boolean;
        openedByAgent?: boolean;
        sessionOnly?: SessionPrivacyRequest;
    },
): Promise<string | undefined> {
    // Content of a session-only page goes to an Incognito page unless the caller named a profile.
    const inherited = options?.openedByAgent ? undefined
        : resolveSessionPrivacy(options?.sessionOnly, false, model.query.focusedPage);
    if (inherited && !options?.incognito && options?.profileName === undefined) {
        options = { ...options, incognito: true, ...(inherited === "agent" ? { openedByAgent: true } : {}) };
    }
    const pages = model.state.get().pages;
    const activePage = model.query.activePage;
    const activeIndex = activePage ? pages.indexOf(activePage) : -1;

    const matchesBrowser = (page: PageModel) => {
        const editor = page.mainEditor;
        if (!(editor instanceof BrowserEditor) || model.boardPageRouter.getRunPageOwner(page)) return false;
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

    const profileName = options?.incognito
        ? undefined
        : (options?.profileName ??
              settings.get("browser-default-profile")) || undefined;
    const showOptions: ShowBrowserPageOptions = {
        url,
        ...(options?.openedByAgent ? { openedByAgent: true } : {}),
        ...(options?.incognito
            ? { incognito: true }
            : profileName
              ? { profileName }
              : {}),
    };
    const page = await showBrowserPage(model, showOptions);
    return page?.id;
}
