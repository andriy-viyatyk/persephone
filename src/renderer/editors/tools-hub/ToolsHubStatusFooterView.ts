import { EditorToolbarView } from "../base/EditorToolbarView";
import { ButtonView } from "../../uikit/Button/ButtonView";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import type { ToolsHubStatus } from "./tools-hub-status";
import "../../uikit/Button/Button.css";
import "./ToolsHubStatusFooterView.css";

export class ToolsHubStatusFooterView extends VanillaView<{ status: ToolsHubStatus }> {
    private readonly toolbar: EditorToolbarView;
    private readonly content = document.createElement("span");
    private readonly buttons: ButtonView[] = [];

    constructor(props: { status: ToolsHubStatus }) {
        const toolbar = new EditorToolbarView({ name: "tools-hub-footer", borderTop: true });
        super(props, toolbar.root);
        this.toolbar = this.child(toolbar);
    }

    protected onMount(): void {
        this.content.dataset.name = "tools-hub-status";
        this.content.dataset.part = "hub-status";
        this.toolbar.mount();
        this.toolbar.setContent(this.content);
        this.own(this.props.status.subscribe(() => this.render()));
        this.render();
    }

    protected onDispose(): void {
        this.buttons.length = 0;
    }

    private render(): void {
        for (const button of this.buttons.splice(0)) this.releaseChild(button);
        const entries = this.props.status.entries();
        this.content.dataset.tone = entries[0]?.tone ?? "info";
        const nodes = entries.map((entry) => {
            const item = document.createElement("span");
            item.dataset.part = "status-entry";
            item.dataset.tone = entry.tone;
            if (entry.name) item.dataset.name = entry.name;
            item.title = entry.text;
            const text = document.createElement("span");
            text.dataset.part = "status-text";
            text.textContent = entry.text;
            item.append(text);
            if (entry.action) {
                const action = entry.action;
                const button = this.child(new ButtonView({
                    name: action.name,
                    size: "sm",
                    variant: "link",
                    disabled: action.disabled,
                    children: action.label,
                    onClick: action.run,
                }));
                this.buttons.push(button);
                item.append(button.root);
                button.mount();
            }
            return item;
        });
        this.content.replaceChildren(...nodes);
    }
}
