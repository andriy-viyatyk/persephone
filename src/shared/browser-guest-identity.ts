/** Who a `<webview>` guest is, written by the app window into the element's `webpreferences` and read by main. */
export const GUEST_IDENTITY_KEY = "persephoneGuest";
export interface BrowserGuestIdentity { editorId: string; internalTabId: string; pageId?: string }

const ID = /^[A-Za-z0-9._-]{1,100}$/;

/** The `webpreferences` attribute value, or undefined when an id cannot be written safely. */
export function formatGuestIdentity({ editorId, internalTabId, pageId }: BrowserGuestIdentity): string | undefined {
    if (!ID.test(editorId) || !ID.test(internalTabId) || (pageId && !ID.test(pageId))) return undefined;
    return `${GUEST_IDENTITY_KEY}=g1:${editorId}:${internalTabId}:${pageId ?? ""}`;
}

/** Parse the value Electron put in `webPreferences[GUEST_IDENTITY_KEY]`. Anything unexpected is undefined. */
export function parseGuestIdentity(value: unknown): BrowserGuestIdentity | undefined {
    if (typeof value !== "string") return undefined;
    const [version, editorId, internalTabId, pageId, ...rest] = value.split(":");
    if (version !== "g1" || rest.length || pageId === undefined) return undefined;
    if (!ID.test(editorId) || !ID.test(internalTabId) || (pageId !== "" && !ID.test(pageId))) return undefined;
    return { editorId, internalTabId, ...(pageId ? { pageId } : {}) };
}
