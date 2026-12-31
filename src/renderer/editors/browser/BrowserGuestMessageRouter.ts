import { BrowserGuestMessageChannel, type GuestMessage } from "../../../ipc/browser-guest-messages";
import { reportFramePress } from "../../uikit/shared/frame-press";
import type { BrowserEditor } from "./BrowserEditor";
import { BrowserNotificationFocus } from "./browser-notification-focus";

/** The one place that decides what each parsed guest message means. */
export class BrowserGuestMessageRouter {
    private readonly notificationFocus: BrowserNotificationFocus;

    constructor(private readonly model: BrowserEditor) {
        this.notificationFocus = new BrowserNotificationFocus(model);
    }

    /** `source` is the webview that raised the message; only the notification click uses it (stale-guest guard). */
    handle(tabId: string, msg: GuestMessage, frameId: [number, number], source: Electron.WebviewTag): void {
        const model = this.model;
        switch (msg.channel) {
            case BrowserGuestMessageChannel.pageTitle:
                model.updateTab(tabId, { pageTitle: msg.payload }); return;
            case BrowserGuestMessageChannel.pageFavicon: {
                const pageUrl = model.webview.get(tabId)?.getURL() || model.findTab(tabId)?.url || "";
                model.tabs.onFavicon(tabId, pageUrl, msg.payload);
                return;
            }
            case BrowserGuestMessageChannel.pointerDown: {
                const webview = model.webview.get(tabId);
                if (webview) reportFramePress(webview);
                return;
            }
            case BrowserGuestMessageChannel.showFindBar:
                model.find.open(); return;
            case BrowserGuestMessageChannel.hideFindBar:
                if (model.find.state.get().findBarVisible) model.find.close(); return;
            case BrowserGuestMessageChannel.clickedImages:
                model.bookmarks.trackClickedImages(tabId, msg.payload); return;
            case BrowserGuestMessageChannel.translationUnits:
            case BrowserGuestMessageChannel.translationReady:
                model.translation.handleFrame(tabId, frameId, msg.channel, msg.payload); return;
            case BrowserGuestMessageChannel.pointerLock:
                if (msg.payload.locked) model.webview.exclusiveAccess.show(tabId, "pointer-lock");
                else model.webview.exclusiveAccess.hide(tabId, "pointer-lock");
                return;
            case BrowserGuestMessageChannel.notificationClick:
                this.notificationFocus.show(tabId, source); return;
            case BrowserGuestMessageChannel.protectedMediaRefused:
                void model.prompts.askProtectedMedia(tabId); return;
            default: {
                const exhaustive: never = msg;
                return exhaustive;
            }
        }
    }
}
