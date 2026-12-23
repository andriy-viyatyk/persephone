import { t } from "../../../shared/i18n/t";
import type { BrowserSessionState } from "../../../shared/browser-session/browser-session-types";
import type { PageModel } from "../../api/pages/PageModel";
import { tabBrowserSessions } from "../../api/pages/page-tab-state";
import { createIconElement } from "../../uikit/shared/slots";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { DotView } from "../../uikit/Dot/DotView";
import { IconButtonView } from "../../uikit/IconButton/IconButtonView";
import { PopoverView } from "../../uikit/Popover/PopoverView";
import { BrowserSessionsPopoverContent, sessionSite } from "./BrowserSessionsPopoverView";
import { nextElementId } from "../../uikit/shared/element-id";

export interface PageTabSessionsButtonProps { page: PageModel }

/**
 * The tab's sessions button: globe icon, attention dot, tooltip (one line per session) and the
 * popover's lifetime. The owning tab inserts `root` while `sync` reports sessions and removes it
 * otherwise; this view owns nothing outside its own root.
 */
export class PageTabSessionsButton extends VanillaView<PageTabSessionsButtonProps> {
    private readonly button: IconButtonView;
    private readonly dot: DotView;
    private popover: PopoverView | undefined;
    private sessions: readonly BrowserSessionState[] = [];

    public constructor(props: PageTabSessionsButtonProps) {
        super(props, document.createElement("span"));
        this.button = new IconButtonView({
            name: "tab-sessions",
            size: "sm",
            title: t("shell.browserSessionsButton"),
            icon: createIconElement("globe"),
            onClick: (event) => {
                event.stopPropagation();
                this.togglePopover();
            },
        });
        this.button.root.dataset.id = nextElementId("tab-sessions");
        this.dot = new DotView({ name: "tab-sessions-attention", color: "warning", size: "xs" });
    }

    protected onMount(): void {
        this.root.dataset.part = "sessions-button";
        this.child(this.button).mount();
        this.child(this.dot).mount();
        this.root.append(this.button.root, this.dot.root);
        this.dot.root.hidden = true;
    }

    protected onDispose(): void {
        // Children are already disposed; the popover's root lives in the overlay layer.
        this.popover?.root.remove();
        this.popover = undefined;
    }

    /** Applies the window's session list; returns whether this page owns any session (the tab shows the button then). */
    sync(page: PageModel, all: readonly BrowserSessionState[]): boolean {
        this.update({ page });
        const { sessions, attention } = tabBrowserSessions(all, page);
        this.sessions = sessions;
        this.root.toggleAttribute("data-attention", attention);
        this.dot.root.hidden = !attention;
        this.button.update({
            name: "tab-sessions",
            size: "sm",
            title: this.tooltipText(sessions),
            warning: attention || undefined,
            icon: createIconElement("globe"),
            onClick: (event) => {
                event.stopPropagation();
                this.togglePopover();
            },
        });
        if (sessions.length === 0) this.closePopover();
        return sessions.length > 0;
    }

    private tooltipText(sessions: readonly BrowserSessionState[]): string {
        if (sessions.length === 0) return t("shell.browserSessionsButton");
        return sessions.map((session) => {
            const state = session.visible ? t("shell.sessionVisible") : t("shell.sessionHidden");
            const marker = session.attention ? ` - ${t("shell.sessionAttentionMarker")}` : "";
            return `${sessionSite(session)} (${state})${marker}`;
        }).join("\n");
    }

    private togglePopover(): void {
        if (this.popover) this.closePopover();
        else this.openPopover();
    }

    private openPopover(): void {
        const popover = new PopoverView({
            name: "tab-sessions-popover",
            open: true,
            elementRef: this.button.root,
            outsideClickIgnoreSelector: `[data-id="${this.button.root.dataset.id}"]`,
            placement: "bottom-start",
            maxHeight: "calc(100vh - 16px)",
            onClose: () => { if (this.popover === popover) this.closePopover(); },
            contentView: (host) => new BrowserSessionsPopoverContent({
                host,
                sessionsOf: (all) => tabBrowserSessions(all, this.props.page).sessions,
                onClose: () => { if (this.popover === popover) this.closePopover(); },
            }),
        });
        this.popover = this.child(popover);
        popover.mount();
    }

    private closePopover(): void {
        const popover = this.popover;
        if (!popover) return;
        this.popover = undefined;
        this.releaseChild(popover);
        popover.root.remove();
    }
}
