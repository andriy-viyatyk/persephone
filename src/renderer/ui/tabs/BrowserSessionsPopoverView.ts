import { t } from "../../../shared/i18n/t";
import { isUrlWithinSessionHosts } from "../../../shared/browser-session/session-hosts";
import type { BrowserSessionProfile, BrowserSessionState } from "../../../shared/browser-session/browser-session-types";
import { browserSessions } from "../../api/browser-sessions";
import { browserSessionsStore } from "../../api/browser-sessions/session-store";
import { guard } from "../../core/utils/guard";
import { ButtonView, type ButtonViewProps } from "../../uikit/Button/ButtonView";
import { TruncatedTextView } from "../../uikit/TruncatedText/TruncatedTextView";
import { attachTooltip, type TooltipAttachment } from "../../uikit/Tooltip/attach-tooltip";
import { KeyedList } from "../../uikit/shared/keyed-list";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import "./BrowserSessionsPopover.css";

export function sessionSite(session: BrowserSessionState): string {
    try { return new URL(session.url).host || session.hosts[0] || session.url; } catch { return session.hosts[0] ?? session.url; }
}

function profileText(profile: BrowserSessionProfile): string {
    if (profile.kind === "private") return t("shell.sessionProfilePrivate");
    if (profile.kind === "tor") return t("shell.sessionProfileTor");
    return profile.name || t("shell.sessionProfileDefault");
}

function attentionText(session: BrowserSessionState): string {
    return session.attention ? t("shell.sessionAttentionNavigationBlocked", { url: session.attention.url }) : "";
}

/** The same hosts rule the service applies to Hide, so the button and the service cannot diverge. */
function hideBlocked(session: BrowserSessionState): boolean {
    return session.visible && !isUrlWithinSessionHosts(session.url, session.hosts);
}

interface SessionRowProps { session: BrowserSessionState }

/** One session: site, profile, URL, state, attention text and the Show/Hide and Close actions. */
class BrowserSessionRowView extends VanillaView<SessionRowProps> {
    private readonly site = document.createElement("span");
    private readonly state = document.createElement("span");
    private readonly profile = document.createElement("span");
    private readonly attention = document.createElement("div");
    private readonly toggleHost = document.createElement("span");
    private readonly urlText: TruncatedTextView;
    private readonly toggleButton: ButtonView;
    private readonly closeButton: ButtonView;
    private toggleTooltip: TooltipAttachment | undefined;

    public constructor(props: SessionRowProps) {
        super(props, document.createElement("div"));
        this.urlText = new TruncatedTextView({ name: "tab-session-url", children: "" });
        this.toggleButton = new ButtonView(this.toggleProps(props.session));
        this.closeButton = new ButtonView({
            name: "tab-session-close",
            size: "small",
            children: t("shell.sessionClose"),
            onClick: () => this.run(() => browserSessions.user.close(this.props.session.id)),
        });
    }

    protected onMount(): void {
        this.root.dataset.name = "tab-session-row";
        const heading = document.createElement("div");
        heading.dataset.part = "heading";
        this.site.dataset.part = "site";
        this.state.dataset.part = "state";
        this.profile.dataset.part = "profile";
        heading.append(this.site, this.profile, this.state);
        this.attention.dataset.part = "attention";
        const actions = document.createElement("div");
        actions.dataset.part = "actions";
        this.toggleHost.dataset.part = "toggle-host";
        this.child(this.urlText).mount();
        this.child(this.toggleButton).mount();
        this.child(this.closeButton).mount();
        this.toggleHost.append(this.toggleButton.root);
        actions.append(this.toggleHost, this.closeButton.root);
        this.root.append(heading, this.urlText.root, this.attention, actions);
        // The tooltip sits on the wrapper: a disabled button receives no pointer events.
        this.toggleTooltip = attachTooltip(this.toggleHost, { content: null, placement: "bottom" });
        this.own(() => this.toggleTooltip?.dispose());
        this.render(this.props.session);
    }

    protected onUpdate(props: SessionRowProps): void {
        this.render(props.session);
    }

    private render(session: BrowserSessionState): void {
        this.root.dataset.sessionId = session.id;
        this.root.dataset.visible = String(session.visible);
        if (session.attention) this.root.dataset.attention = session.attention.reason;
        else delete this.root.dataset.attention;
        this.site.textContent = sessionSite(session);
        this.profile.textContent = profileText(session.profile);
        this.state.textContent = session.visible ? t("shell.sessionVisible") : t("shell.sessionHidden");
        this.urlText.update({ name: "tab-session-url", children: session.url });
        const attention = attentionText(session);
        this.attention.textContent = attention;
        this.attention.hidden = attention === "";
        this.toggleButton.update(this.toggleProps(session));
        this.toggleTooltip?.update({
            content: hideBlocked(session) ? t("shell.sessionHideBlocked") : null,
            placement: "bottom",
        });
    }

    private toggleProps(session: BrowserSessionState): ButtonViewProps {
        return {
            name: "tab-session-toggle",
            size: "small",
            disabled: hideBlocked(session),
            children: session.visible ? t("shell.sessionHide") : t("shell.sessionShow"),
            onClick: () => {
                const { id, visible } = this.props.session;
                this.run(() => (visible ? browserSessions.user.hide(id) : browserSessions.user.show(id)));
            },
        };
    }

    /** No optimistic update: the service's visibility/close event updates the store and the row. */
    private run(action: () => Promise<unknown>): void {
        void guard(t("shell.sessionsActionFailed"), action);
    }
}

export interface BrowserSessionsPopoverContentProps {
    host: HTMLElement;
    /** The sessions of the tab's page out of the window's full list. */
    sessionsOf: (all: readonly BrowserSessionState[]) => readonly BrowserSessionState[];
    onClose: () => void;
}

/**
 * Popover content adopting the popover shell as its root: it never writes dataset.type, className
 * or replaceChildren on it (PopoverFloatingView reasserts them). Rows follow the store live and the
 * popover closes itself when the page has no sessions left.
 */
export class BrowserSessionsPopoverContent extends VanillaView<BrowserSessionsPopoverContentProps> {
    private list: KeyedList<BrowserSessionState, string, HTMLElement> | undefined;
    private readonly rows = new Map<HTMLElement, BrowserSessionRowView>();

    public constructor(props: BrowserSessionsPopoverContentProps) {
        super(props, props.host as HTMLDivElement);
    }

    protected onMount(): void {
        this.root.dataset.name = "tab-sessions-popover";
        this.root.setAttribute("aria-label", t("shell.browserSessionsButton"));
        this.list = new KeyedList<BrowserSessionState, string, HTMLElement>(this.root, {
            keyOf: (session) => session.id,
            create: (session) => {
                const row = this.child(new BrowserSessionRowView({ session }));
                row.mount();
                this.rows.set(row.root, row);
                return row.root;
            },
            update: (element, session) => this.rows.get(element)?.update({ session }),
            remove: (element) => {
                const row = this.rows.get(element);
                this.rows.delete(element);
                if (row) this.releaseChild(row);
            },
        });
        this.own(() => this.list?.dispose());
        this.listen(this.root, "keydown", (event) => {
            if (event.key === "Escape") { event.preventDefault(); this.props.onClose(); }
        });
        this.bind(browserSessionsStore.state, (state) => state.sessions, (all) => {
            const sessions = this.props.sessionsOf(all);
            if (sessions.length === 0) this.props.onClose();
            else this.list?.update(sessions);
        });
    }
}
