import { webContents, type WebContents } from "electron";
import { pageOwnerOf } from "../browser/page-owner";

/** App windows whose page in front is private or session only, as their renderer last said. */
const privateFront = new WeakSet<WebContents>();

export function setFrontPagePrivacy(window: WebContents, isPrivate: boolean): void {
    if (isPrivate) privateFront.add(window);
    else privateFront.delete(window);
}

/** A browser page (tab, popup) answers for itself; an app window answers for the page in front of it. */
export function isPrivateCopySource(contents: WebContents | null | undefined): boolean {
    if (!contents || contents.isDestroyed()) return false;
    const owner = pageOwnerOf(contents);
    return owner ? owner.isPrivate : privateFront.has(contents);
}

/** For a copy that Chromium wrote: the focused contents, else the window the user used last. */
export function isPrivateCopyInFront(lastUsedWindow: WebContents | undefined): boolean {
    return isPrivateCopySource(webContents.getFocusedWebContents() ?? lastUsedWindow);
}
