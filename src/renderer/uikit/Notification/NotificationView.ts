import { icon } from "@persephone-ui/core";
import { setData } from "../shared/set-data";
import { VanillaView } from "../shared/vanilla-view";

export interface NotificationProps {
    name?: string;
    type: "info" | "success" | "warning" | "error";
    message: string;
}

/** A notice that is a part of the page. For one that comes and goes above it: `ui.notify`. */
export class NotificationView extends VanillaView<NotificationProps> {
    private readonly message = document.createElement("span");

    public constructor(props: NotificationProps) {
        super(props, document.createElement("div"));
        this.root.className = "pk-notification";
        this.root.dataset.type = "notification";
        this.message.className = "pk-notification-text";
    }

    protected onMount(): void {
        this.onUpdate(this.props);
    }

    protected onUpdate({ name, type, message }: NotificationProps): void {
        const { root } = this;
        setData(root.dataset, "name", name);
        root.dataset.tone = type === "error" ? "danger" : type;
        root.setAttribute("role", type === "error" ? "alert" : "status");
        this.message.textContent = message;
        root.replaceChildren(icon(type), this.message);
    }
}
