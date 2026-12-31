import type { BrowserEditor } from "../BrowserEditor";
import { t } from "../../../../shared/i18n/t";
import type { BrowserPermissionPrompt } from "../BrowserPromptsModel";
import type { BrowserFileAccessPrompt } from "../../../../ipc/browser-ipc";
import type { SiteExtensionTrustPromptData } from "../site-extensions/site-extension-trust-prompt";
import { createPanelElement } from "../../../uikit/Panel/panel-style";
import { createTextElement } from "../../../uikit/Text/text-style";
import { VanillaView } from "../../../uikit/shared/vanilla-view";
import { IconButtonView } from "../../../uikit/IconButton/IconButtonView";
import { ButtonView } from "../../../uikit/Button/ButtonView";
import { BROWSER_PERMISSION_LABELS } from "../browser-permission-labels";
import { WarningIcon } from "../../../theme/icons";
import "./BrowserPromptBars.css";

/**
 * The look shared by the bars that wait for an answer (permission request, site-extension trust):
 * a warning tint, a bold left bar and a warning icon, so the bar does not read as page chrome.
 */
function attentionBar(name: string): HTMLDivElement {
    const root = createPanelElement({ name, direction: "row", align: "center", gap: "md", paddingX: "md", paddingY: "xs", shrink: false });
    root.dataset.tone = "attention";
    const icon = WarningIcon.createElement({ width: 18, height: 18 });
    icon.dataset.part = "attention-icon";
    root.append(icon);
    return root;
}

/** Flash the bar (twice, about a second) so a new or repeated request catches the eye; CSS skips it under reduced motion. */
function pulseAttention(root: HTMLElement): void {
    delete root.dataset.pulse;
    void root.offsetWidth; // restart the animation when a pulse is already running
    root.dataset.pulse = "";
}

export class PopupBlockedView extends VanillaView<{ model: BrowserEditor; count: number }> {
    private readonly text = createTextElement("");
    private readonly allow: ButtonView;
    private readonly dismiss: IconButtonView;
    public constructor(props: { model: BrowserEditor; count: number }) {
        const root = createPanelElement({ name: "popup-blocked-bar", direction: "row", align: "center", gap: "md", paddingX: "md", paddingY: "xs", background: "light", borderBottom: true, shrink: false });
        super(props, root); this.allow = this.child(new ButtonView({ name: "popup-allow", size: "small", variant: "quiet", children: t("browser.allow"), onClick: props.model.prompts.allowPopups })); this.dismiss = this.child(new IconButtonView({ name: "popup-dismiss", size: "small", icon: "close", title: t("browser.dismiss"), onClick: props.model.prompts.dismissBlockedPopups }));
        root.append(createPanelElement({ flex: true }, [this.text]), this.allow.root, this.dismiss.root);
    }
    protected onMount(): void { this.allow.mount(); this.dismiss.mount(); this.sync(); }
    protected onUpdate(props: { model: BrowserEditor; count: number }): void { this.props = props; this.sync(); }
    private sync(): void { this.text.textContent = t("browser.blockedPopup", { count: this.props.count }); }
}

function permissionsText(prompt: BrowserPermissionPrompt): string {
    if (prompt.permissions[0] === "mediaKeySystem") return t("browser.permissionProtectedContentRequest");
    const names = prompt.permissions.map((permission) => permission === "openExternal"
        ? t(BROWSER_PERMISSION_LABELS.openExternal.prompt, { scheme: prompt.externalScheme || "external" })
        : BROWSER_PERMISSION_LABELS[permission as keyof typeof BROWSER_PERMISSION_LABELS]
            ? t(BROWSER_PERMISSION_LABELS[permission as keyof typeof BROWSER_PERMISSION_LABELS].prompt)
            : permission);
    return t("browser.permissionRequest", { permissions: names.join(", ") });
}

function fileAccessText({ path, access, isDirectory }: BrowserFileAccessPrompt): string {
    if (isDirectory) return t(access === "write" ? "browser.permissionFileEditFolder" : "browser.permissionFileViewFolder", { path });
    return t(access === "write" ? "browser.permissionFileEditFile" : "browser.permissionFileViewFile", { path });
}

export interface PermissionPromptBarProps {
    model: BrowserEditor;
    prompt: BrowserPermissionPrompt;
    /** Requests waiting on this tab, the shown one included; a rise means the site asked again. */
    waiting: number;
}

function shownPermission({ prompt, waiting }: PermissionPromptBarProps) {
    return { requestId: prompt.requestId, tabId: prompt.internalTabId, waiting, url: prompt.boardScheme?.url };
}

export class PermissionPromptBarView extends VanillaView<PermissionPromptBarProps> {
    private readonly origin = createTextElement("", { color: "light", size: "xs" });
    private readonly requestText = createTextElement("");
    private readonly allow: ButtonView;
    private readonly block: ButtonView;
    /** The request last shown; update() has already replaced this.props when onUpdate runs. */
    private shown: { requestId: string; tabId: string; waiting: number; url: string | undefined };

    public constructor(props: PermissionPromptBarProps) {
        const root = attentionBar("browser-permission-prompt");
        super(props, root);
        const details = createPanelElement({ name: "permission-prompt-copy", flex: true, direction: "column", gap: "xs" });
        this.requestText.dataset.part = "attention-request";
        details.append(this.requestText, this.origin);
        this.allow = this.child(new ButtonView({ name: "permission-allow", size: "small", variant: "primary", children: t("browser.allow"), onClick: () => this.resolve("allow") }));
        this.block = this.child(new ButtonView({ name: "permission-block", size: "small", variant: "quiet", children: t("browser.block"), onClick: () => this.resolve("block") }));
        root.append(details, this.allow.root, this.block.root);
        this.shown = shownPermission(props);
    }

    protected onMount(): void { this.allow.mount(); this.block.mount(); this.sync(); pulseAttention(this.root); }
    protected onUpdate(props: PermissionPromptBarProps): void {
        const previous = this.shown;
        this.shown = shownPermission(props);
        this.sync();
        // Pulse when the request changes, the site asks again while this one waits (for example a
        // second paste), or a board hand-off is asked again with a new URL.
        const askedAgain = this.shown.requestId !== previous.requestId
            || (this.shown.tabId === previous.tabId && this.shown.waiting > previous.waiting)
            || this.shown.url !== previous.url;
        if (askedAgain) pulseAttention(this.root);
    }

    private sync(): void {
        const prompt = this.props.prompt;
        this.origin.textContent = prompt.topLevelOrigin;
        this.origin.dataset.name = "permission-origin";
        this.requestText.textContent = prompt.fileAccess ? fileAccessText(prompt.fileAccess)
            : prompt.boardScheme ? t("browser.permissionOpenBoardScheme", { scheme: prompt.boardScheme.scheme, board: prompt.boardScheme.board })
                : permissionsText(prompt);
        this.requestText.title = prompt.fileAccess?.path ?? prompt.boardScheme?.url ?? "";
        this.requestText.dataset.name = "permission-description";
    }

    private resolve(decision: "allow" | "block"): void {
        this.props.model.prompts.resolvePermissionPrompt(this.props.prompt.requestId, decision);
    }
}

export class SiteExtensionTrustPromptBarView extends VanillaView<{ model: BrowserEditor; prompt: SiteExtensionTrustPromptData }> {
    private readonly copy = createTextElement("");
    private readonly trust: ButtonView;
    private readonly notNow: ButtonView;
    /** The document last offered; update() has already replaced this.props when onUpdate runs. */
    private shown: { tabId: string; documentId: number };
    public constructor(props: { model: BrowserEditor; prompt: SiteExtensionTrustPromptData }) {
        const root = attentionBar("site-extension-trust-prompt");
        super(props, root);
        const details = createPanelElement({ name: "site-extension-trust-copy", flex: true, direction: "column", gap: "xs" });
        this.copy.dataset.part = "attention-message";
        details.append(this.copy);
        this.trust = this.child(new ButtonView({ name: "site-extension-trust", size: "small", variant: "primary", children: t("browser.trust"), onClick: () => void props.model.siteExtensions.trustPrompt(props.prompt.internalTabId, props.prompt.documentId) }));
        this.notNow = this.child(new ButtonView({ name: "site-extension-not-now", size: "small", variant: "quiet", children: t("browser.notNow"), onClick: () => props.model.siteExtensions.dismissPrompt(props.prompt.internalTabId, props.prompt.documentId) }));
        root.append(details, this.trust.root, this.notNow.root);
        this.shown = { tabId: props.prompt.internalTabId, documentId: props.prompt.documentId };
    }
    protected onMount(): void { this.trust.mount(); this.notNow.mount(); this.sync(); pulseAttention(this.root); }
    protected onUpdate(props: { model: BrowserEditor; prompt: SiteExtensionTrustPromptData }): void {
        const previous = this.shown;
        this.shown = { tabId: props.prompt.internalTabId, documentId: props.prompt.documentId };
        this.sync();
        // A new document (reload, navigation, another tab) offering trust again pulses the bar.
        if (this.shown.tabId !== previous.tabId || this.shown.documentId !== previous.documentId) pulseAttention(this.root);
    }
    private sync(): void {
        const { name, host, hosts, fetchHosts, requestRules, available } = this.props.prompt;
        const otherHosts = hosts.filter((item) => item !== host);
        this.copy.textContent = !available
            ? t("browser.siteExtensionTrustPromptInvalid", { name, host })
            : otherHosts.length
                ? t("browser.siteExtensionTrustPrompt", { name, host, otherHosts: otherHosts.join(", ") })
                : t("browser.siteExtensionTrustPromptSingleHost", { name, host });
        if (available) this.copy.textContent += " " + (fetchHosts.length
            ? t("browser.siteExtensionFetchDisclosure", { hosts: fetchHosts.join(", ") })
            : t("browser.siteExtensionNoFetchDisclosure"));
        if (available && requestRules.length) this.copy.textContent += " " + t("browser.siteExtensionRequestRulesDisclosure", {
            count: requestRules.length,
            rules: requestRules.map((rule) => rule.match).join(", "),
        });
        this.copy.dataset.name = "site-extension-trust-prompt-copy";
        this.trust.root.hidden = !available;
    }
}

