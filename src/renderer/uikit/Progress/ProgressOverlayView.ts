import { SpinnerView } from "../Spinner/SpinnerView";
import { applyTextAttributes, resolveTextAttributes } from "../Text/text-style";
import { SubtreeSwap } from "../shared/subtree-swap";
import { VanillaView } from "../shared/vanilla-view";
import { progressState } from "./progressModel";
import "./Progress.css";
import "../Spinner/Spinner.css";
import "../Text/Text.css";
import { ButtonView } from "../Button/ButtonView";
import "../Button/Button.css";

export interface ProgressOverlayProps {
    /** Optional debug label emitted as `data-name` on the root element. Use to disambiguate
     *  multiple instances in DOM inspector output. Never used for styling. */
    name?: string;
    /** A dialog is open: the blocking overlay steps back, and the dialog blocks the window. */
    dialogOpen?: boolean;
}

const HEADER_HEIGHT = 32;
const SYSTEM_BUTTONS_WIDTH = 130;

type OverlayMode = "notification" | "progress" | "locked" | "empty";
type BranchKey = "notification" | "blocking";

interface OverlayProjection {
    mode: OverlayMode;
    label?: string;
    id?: number;
    cancelLabel?: string;
    cancelling?: boolean;
    cancel?: () => void;
}

interface BlockingState {
    mode: "progress" | "locked";
    label?: string;
    id?: number;
    cancelLabel?: string;
    cancelling?: boolean;
    cancel?: () => void;
}

function projectState(state: {
    notifications: Array<{ label: string }>;
    items: Array<{ id: number; label: string; cancelLabel?: string; cancelling: boolean; cancel?: () => void }>;
    locks: Array<unknown>;
}): OverlayProjection {
    if (state.notifications.length > 0) {
        return { mode: "notification", label: state.notifications[0].label };
    }
    if (state.items.length > 0) {
        return { mode: "progress", ...state.items[0] };
    }
    if (state.locks.length > 0) {
        return { mode: "locked" };
    }
    return { mode: "empty" };
}

class NotificationBranchView extends VanillaView<{ label: string }> {
    private message: HTMLSpanElement | undefined;

    public constructor(props: { label: string }) {
        super(props, document.createElement("div"));
        this.root.dataset.part = "notification";
    }

    protected onMount(): void {
        this.message = document.createElement("span");
        this.root.append(this.message);
        this.updateMessage(this.props.label);
    }

    protected onUpdate(props: { label: string }): void {
        this.updateMessage(props.label);
    }

    private updateMessage(label: string): void {
        if (!this.message) return;
        applyTextAttributes(
            this.message,
            resolveTextAttributes({ size: "base" }),
        );
        this.message.textContent = label;
    }
}

class ProgressPillView extends VanillaView<OverlayProjection> {
    private spinner: SpinnerView | undefined;
    private message: HTMLSpanElement | undefined;
    private cancelButton: ButtonView | undefined;

    public constructor(props: OverlayProjection) {
        super(props, document.createElement("div"));
        this.root.dataset.part = "progress-pill";
        // The spinner is created in onMount(); creating it here as well registered a
        // second child that was owned but never mounted and immediately overwritten —
        // a leak, and a constructor that builds child DOM (uikit/CLAUDE.md).
    }

    protected onMount(): void {
        this.spinner = this.child(new SpinnerView({ size: 18 }));
        this.message = document.createElement("span");
        this.root.append(this.spinner.root, this.message);
        this.spinner.mount();
        this.updateMessage(this.props);
    }

    protected onUpdate(props: OverlayProjection): void {
        this.updateMessage(props);
    }

    private updateMessage(props: OverlayProjection): void {
        if (!this.message) return;
        applyTextAttributes(
            this.message,
            resolveTextAttributes({ size: "base" }),
        );
        this.message.textContent = props.label ?? "";
        if (props.cancelLabel && props.cancel) {
            const buttonProps = { name: "progress-cancel", children: props.cancelLabel, disabled: !!props.cancelling, onClick: props.cancel };
            if (!this.cancelButton) {
                this.cancelButton = this.child(new ButtonView(buttonProps));
                this.cancelButton.mount();
                this.root.append(this.cancelButton.root);
            } else this.cancelButton.update(buttonProps);
        } else if (this.cancelButton) {
            this.releaseChild(this.cancelButton);
            this.cancelButton = undefined;
        }
    }
}

class BlockingBranchView extends VanillaView<BlockingState> {
    private header: HTMLDivElement | undefined;
    private content: HTMLDivElement | undefined;
    private progressSwap: SubtreeSwap<"progress"> | undefined;
    private progressView: ProgressPillView | undefined;

    public constructor(props: BlockingState) {
        super(props, document.createElement("div"));
        this.root.dataset.part = "blocking";
        // `header` and `content` are created in onMount(), so touching them here
        // threw "Cannot read properties of undefined (reading 'dataset')" on every
        // construction — which broke the application's blocking progress overlay.
        // onMount() already sets both attributes; the constructor must not build or
        // touch child DOM (uikit/CLAUDE.md). Same defect as NotificationView.
    }

    protected onMount(): void {
        this.header = document.createElement("div");
        this.header.dataset.part = "header";
        this.content = document.createElement("div");
        this.content.dataset.part = "content";
        this.progressSwap = new SubtreeSwap<"progress">(this.content);
        this.root.append(this.header, this.content);
        this.own(() => this.progressSwap?.dispose());
        this.updateBlocking(this.props);
    }

    protected onUpdate(props: BlockingState): void {
        this.updateBlocking(props);
    }

    private updateBlocking(props: BlockingState): void {
        if (!this.progressSwap) return;
        let created: ProgressPillView | undefined;
        this.progressSwap.set(
            props.mode === "progress" ? "progress" : null,
            () => {
                this.progressView = new ProgressPillView(props);
                created = this.progressView;
                return this.progressView;
            },
        );

        if (created) {
            try {
                created.mount();
            } catch (error) {
                try {
                    this.progressSwap.clear();
                } catch {
                    // Preserve the mount failure after attempting full cleanup.
                }
                this.progressView = undefined;
                throw error;
            }
        } else if (props.mode === "locked") {
            this.progressView = undefined;
        } else if (this.progressView) {
            this.progressView.update(props);
        }
    }
}

export class ProgressOverlayView extends VanillaView<ProgressOverlayProps> {
    private modeHost: HTMLDivElement | undefined;
    private branchSwap: SubtreeSwap<BranchKey> | undefined;
    private notificationView: NotificationBranchView | undefined;
    private blockingView: BlockingBranchView | undefined;

    public constructor(props: ProgressOverlayProps) {
        super(props, document.createElement("div"));
    }

    protected onMount(): void {
        this.modeHost = document.createElement("div");
        this.modeHost.dataset.part = "mode";
        this.branchSwap = new SubtreeSwap<BranchKey>(this.modeHost);
        this.root.append(this.modeHost);
        this.root.style.setProperty("--progress-header-height", `${HEADER_HEIGHT}px`);
        this.root.style.setProperty("--progress-system-buttons-width", `${SYSTEM_BUTTONS_WIDTH}px`);
        this.own(() => this.branchSwap?.dispose());
        this.applyName(this.props.name);
        this.applyDialogOpen(this.props.dialogOpen);
        this.bind(progressState, projectState, (projection) => this.applyProjection(projection));
    }

    protected onUpdate(props: ProgressOverlayProps): void {
        this.applyName(props.name);
        this.applyDialogOpen(props.dialogOpen);
    }

    private applyDialogOpen(dialogOpen: boolean | undefined): void {
        this.root.toggleAttribute("data-dialog-open", Boolean(dialogOpen));
    }

    private applyProjection(projection: OverlayProjection): void {
        if (!this.branchSwap) return;
        if (projection.mode === "empty") {
            delete this.root.dataset.mode;
            this.branchSwap.clear();
            this.notificationView = undefined;
            this.blockingView = undefined;
            return;
        }

        this.root.dataset.mode = projection.mode;

        if (projection.mode === "notification") {
            let created: NotificationBranchView | undefined;
            this.branchSwap.set("notification", () => {
                created = new NotificationBranchView({ label: projection.label ?? "" });
                this.notificationView = created;
                return created;
            });
            if (created) {
                this.mountBranch(created);
            } else {
                this.notificationView?.update({ label: projection.label ?? "" });
            }
            return;
        }

        let created: BlockingBranchView | undefined;
        this.branchSwap.set("blocking", () => {
            created = new BlockingBranchView({
                mode: projection.mode === "progress" ? "progress" : "locked",
                label: projection.label,
                id: projection.id, cancelLabel: projection.cancelLabel,
                cancelling: projection.cancelling, cancel: projection.cancel,
            });
            this.blockingView = created;
            return created;
        });
        if (created) {
            this.mountBranch(created);
        } else {
            this.blockingView?.update({
                mode: projection.mode === "progress" ? "progress" : "locked",
                label: projection.label,
                id: projection.id, cancelLabel: projection.cancelLabel,
                cancelling: projection.cancelling, cancel: projection.cancel,
            });
        }
    }

    private mountBranch(view: VanillaView<unknown>): void {
        try {
            view.mount();
        } catch (error) {
            try {
                this.branchSwap.clear();
            } catch {
                // Preserve the branch mount failure after attempting full cleanup.
            }
            throw error;
        }
    }

    private applyName(name: string | undefined): void {
        this.root.dataset.type = "progress-overlay";
        if (name === undefined) delete this.root.dataset.name;
        else this.root.dataset.name = name;
    }
}
