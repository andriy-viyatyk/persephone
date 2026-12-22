import { webContents as electronWebContents, type WebContents } from "electron";
import type { SenderPolicy } from "../ipc-sender-guard";
import { browserGuests } from "./BrowserGuestRegistry";
import { browserPopups } from "./BrowserPopupRegistry";
import { isPrivatePageSession } from "./private-session";
import type { BrowserGuest } from "./BrowserGuest";
import type { UserActivation } from "./user-activation";

/** How many opener hops a pending popup follows to reach a registered page. */
const MAX_OPENER_DEPTH = 8;

interface PageOwnerBase {
    /** One session fact (`isPrivatePageSession`), evaluated on first read: hot paths (network log) never pay for it. */
    readonly isPrivate: boolean;
}

/** A registered browser tab guest. */
export interface TabPageOwner extends PageOwnerBase {
    readonly kind: "tab";
    readonly host: WebContents;
    readonly editorId: string;
    readonly pageId?: string;
    readonly guest: BrowserGuest;
    /** `<editorId>/<internalTabId>` */
    readonly registrationKey: string;
    /** The tab's own gesture state. */
    readonly activation: UserActivation;
}

/** A popup window at any depth, resolved through its root tab. */
export interface PopupPageOwner extends PageOwnerBase {
    readonly kind: "popup";
    readonly host: WebContents;
    readonly editorId: string;
    readonly pageId?: string;
    /** The root tab, if still registered. */
    readonly guest?: BrowserGuest;
    readonly popupId: string;
    /** `<editorId>/<popupId>` */
    readonly registrationKey: string;
    /** The popup's OWN gesture state (BUG-2), not the tab's. */
    readonly activation: UserActivation;
}

/** A browser page contents no registry knows yet: an unregistered `<webview>`, a popup window before `guardPopupWindow`
 *  registers it, or any other contents on a private page session. Has no gesture. */
export interface PendingPageOwner extends PageOwnerBase {
    readonly kind: "pending";
    /** `hostWebContents` of the webview, or the resolved opener's host; undefined if unknown. */
    readonly host?: WebContents;
    /** Only when an opener chain reaches a registered page. */
    readonly editorId?: string;
    readonly activation: undefined;
}

export type PageOwner = TabPageOwner | PopupPageOwner | PendingPageOwner;
export type RegisteredPageOwner = TabPageOwner | PopupPageOwner;

/** Adds the lazy `isPrivate` fact to an owner record. */
function withPrivateFact<T extends PageOwnerBase>(base: Omit<T, "isPrivate">, contents: WebContents): T {
    let cached: boolean | undefined;
    return Object.defineProperty(base, "isPrivate", {
        enumerable: true,
        get: (): boolean => (cached ??= isPrivatePageSession(contents.session)),
    }) as T;
}

/** Registry lookups only (tab, then popup). Safe on hot paths: no `getType`, session scan or Tor scan runs here. */
export function registeredPageOwnerOf(contents: WebContents): RegisteredPageOwner | undefined {
    if (contents.isDestroyed()) return undefined;
    const guest = browserGuests.getByWebContents(contents);
    if (guest) {
        return withPrivateFact<TabPageOwner>({
            kind: "tab", host: guest.senderWebContents, editorId: guest.tabId, pageId: guest.pageId,
            guest, registrationKey: guest.key, activation: guest.activation,
        }, contents);
    }
    const popup = browserPopups.findByWebContents(contents);
    if (popup) {
        return withPrivateFact<PopupPageOwner>({
            kind: "popup", host: popup.sender, editorId: popup.editorId, pageId: popup.pageId,
            guest: browserGuests.get(popup.rootKey), popupId: popup.popupId, registrationKey: popup.key,
            activation: popup.activation,
        }, contents);
    }
    return undefined;
}

function openerContentsOf(contents: WebContents): WebContents | undefined {
    const frame = contents.opener;
    if (!frame) return undefined;
    try {
        return electronWebContents.fromFrame(frame);
    } catch {
        return undefined;
    }
}

function pendingOwnerOf(contents: WebContents, depth: number): PendingPageOwner | undefined {
    const type = contents.getType();
    let host: WebContents | undefined;
    let editorId: string | undefined;
    if (type === "webview") {
        host = contents.hostWebContents ?? undefined;
    } else if (type === "window" && browserGuests.hasSessionGuest(contents.session)) {
        const opener = depth < MAX_OPENER_DEPTH ? openerContentsOf(contents) : undefined;
        const openerOwner = opener && opener !== contents ? ownerOf(opener, depth + 1) : undefined;
        host = openerOwner?.host;
        editorId = openerOwner?.editorId;
    } else if (!isPrivatePageSession(contents.session)) {
        return undefined;
    }
    return withPrivateFact<PendingPageOwner>({ kind: "pending", host, editorId, activation: undefined }, contents);
}

function ownerOf(contents: WebContents, depth: number): PageOwner | undefined {
    return registeredPageOwnerOf(contents) ?? (contents.isDestroyed() ? undefined : pendingOwnerOf(contents, depth));
}

/** Whose browser page a webContents is (tab, popup at any depth, or pending); undefined when it is not a browser page. */
export function pageOwnerOf(contents: WebContents): PageOwner | undefined {
    return ownerOf(contents, 0);
}

/** A browser page guest: a registered tab, or a not-yet-registered `<webview>` (pending). Excludes popup windows and any
 *  other pending contents. Shares `pageOwnerOf`'s resolution, so nobody else tests `getType() === "webview"`. */
export function isBrowserGuestContents(contents: WebContents): boolean {
    const owner = pageOwnerOf(contents);
    return owner?.kind === "tab" || (owner?.kind === "pending" && contents.getType() === "webview");
}

/** A frame of a browser page guest (a tab or a not-yet-registered guest). Excludes popups and the app renderer. */
export const requireBrowserGuestPage: SenderPolicy = (event) => isBrowserGuestContents(event.sender);

/** The registered owner of a webContents id, for the network logger. */
export function pageOwnerOfId(webContentsId: number): RegisteredPageOwner | undefined {
    const contents = electronWebContents.fromId(webContentsId);
    return contents ? registeredPageOwnerOf(contents) : undefined;
}

/** CDP: the tab guest's contents, else the popup's. */
export function webContentsForRegistrationKey(key: string): WebContents | undefined {
    const guest = browserGuests.get(key);
    return guest && !guest.webContents.isDestroyed() ? guest.webContents : browserPopups.getWebContents(key);
}

/** Privacy of the page registered under `key`. A key no registry can answer for counts as private (fail closed). */
export function isPrivateRegistrationKey(key: string): boolean {
    const contents = webContentsForRegistrationKey(key);
    return (contents ? registeredPageOwnerOf(contents)?.isPrivate : undefined) ?? true;
}

export function logAttributionOf(owner: PageOwner | undefined): { pageId?: string; editorId: string; popupId?: string } | undefined {
    if (owner?.kind === "tab") return { pageId: owner.pageId, editorId: owner.editorId };
    if (owner?.kind === "popup") return { pageId: owner.pageId, editorId: owner.editorId, popupId: owner.popupId };
    return undefined;
}
