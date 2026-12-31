import { createContentsElement } from "../../../uikit/shared/create-contents-element";
import { setTooltip } from "@persephone-ui/core";
import { createIconElement } from "../../../uikit/shared/slots";
import { t } from "../../../../shared/i18n/t";

/** What stands in the header of a side panel. */
export interface SidePanelHeaderParts {
    title: string;
    tooltip?: string;
    icon?: Element;
    actions: Element[];
}

/** The header of one panel in the stack; the panel's own view says what stands in it. */
export interface SidePanelHeaderHost {
    show(parts: SidePanelHeaderParts | undefined): void;
}

export interface SideBarPanelHeaderProps {
    headerHost: SidePanelHeaderHost | null;
    icon?: Node;
    /** Stands between the icon and the title. */
    badge?: Element;
    title: string;
    titleAttribute?: string;
    actions?: Element;
    onShowMain?: () => void;
    showMainTitle?: string;
    showMainActive?: boolean;
}

export interface SideBarPanelHeaderHandle {
    update(props: SideBarPanelHeaderProps): void;
    dispose(): void;
}

class SideBarPanelHeader implements SideBarPanelHeaderHandle {
    private readonly iconPlace = createContentsElement("side-panel-icon");
    private readonly showMainButton = document.createElement("button");
    private host: SidePanelHeaderHost | null = null;
    private showMain: (() => void) | undefined;
    private disposed = false;

    public constructor(props: SideBarPanelHeaderProps) {
        const button = this.showMainButton;
        button.type = "button";
        button.className = "pk-icon-button";
        button.dataset.type = "sidebar-show-main";
        button.append(createIconElement("chevron-right"));
        button.addEventListener("click", () => this.showMain?.());
        this.update(props);
    }

    public update(props: SideBarPanelHeaderProps): void {
        if (this.disposed) return;
        this.showMain = props.onShowMain;
        // The colour says it, and not a filled button: the header has only small signs.
        if (props.showMainActive) this.showMainButton.dataset.tone = "accent";
        else delete this.showMainButton.dataset.tone;
        const showMainTitle = props.showMainTitle ?? t("shell.secondaryViewHeaderTooltip");
        this.showMainButton.setAttribute("aria-label", showMainTitle);
        setTooltip(this.showMainButton, showMainTitle);

        if (this.host !== props.headerHost) this.host?.show(undefined);
        this.host = props.headerHost;
        this.host?.show({
            title: props.title,
            tooltip: props.titleAttribute,
            icon: this.iconOf(props),
            actions: [
                ...(props.actions ? [props.actions] : []),
                ...(props.onShowMain ? [this.showMainButton] : []),
            ],
        });
    }

    public dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.showMain = undefined;
        this.host?.show(undefined);
        this.host = null;
    }

    private iconOf({ icon, badge }: SideBarPanelHeaderProps): Element | undefined {
        const wanted = [icon, badge].filter((node) => node !== undefined);
        if (wanted.length === 0) return undefined;
        const { childNodes } = this.iconPlace;
        const isSame = wanted.length === childNodes.length && wanted.every((node, index) => node === childNodes[index]);
        if (!isSame) this.iconPlace.replaceChildren(...wanted);
        return this.iconPlace;
    }
}

export function createSideBarPanelHeader(props: SideBarPanelHeaderProps): SideBarPanelHeaderHandle {
    return new SideBarPanelHeader(props);
}
