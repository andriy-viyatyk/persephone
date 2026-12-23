import { t } from "../../../../shared/i18n/t";
import { VanillaView } from "../../../uikit/shared/vanilla-view";
import type { ExclusiveAccessNotice } from "../BrowserExclusiveAccessModel";

/**
 * State lives in `BrowserExclusiveAccessModel`; this view draws it. The host's notice when a page takes the whole screen or hides the mouse pointer: it names the page's
 * origin and the Esc key, so a full-screen page cannot pass off fake Persephone chrome or a fake
 * system prompt as real. Drawn by the host above the webview and ignores the mouse.
 *
 * In HTML fullscreen the `<webview>` element itself is the host document's fullscreen element, so it sits
 * in the top layer, above any z-index; the notice then joins the top layer as a manual popover, added
 * after the webview and so drawn over it.
 */
export class BrowserExclusiveAccessNotice extends VanillaView<Record<string, never>> {
    public constructor() {
        super({}, document.createElement("div"));
        this.root.dataset.exclusiveAccessNotice = "";
        this.root.dataset.name = "browser-exclusive-access-notice";
        this.root.setAttribute("role", "status");
        this.root.hidden = true;
    }

    protected onMount(): void {
        this.listen(document, "fullscreenchange", this.restack);
    }

    /** Draw the model's notice for this tab, or hide the element when there is none. */
    render(notice: ExclusiveAccessNotice | undefined): void {
        if (!notice) {
            if (this.root.hidden) return;
            this.root.hidden = true;
            this.restack();
            return;
        }
        const name = notice.origin || t("browser.exclusiveAccessThisPage");
        this.root.dataset.kind = notice.kind;
        this.root.textContent = notice.kind === "fullscreen"
            ? t("browser.fullscreenNotice", { origin: name })
            : t("browser.pointerLockNotice", { origin: name });
        this.root.hidden = false;
        this.restack();
    }

    /** Over a fullscreen element only the top layer is visible: join it while shown and fullscreen. */
    private readonly restack = (): void => {
        const onTop = !this.root.hidden && !!document.fullscreenElement;
        if (this.root.matches(":popover-open")) this.root.hidePopover();
        if (!onTop) { this.root.removeAttribute("popover"); return; }
        this.root.popover = "manual";
        this.root.showPopover();
    };
}
