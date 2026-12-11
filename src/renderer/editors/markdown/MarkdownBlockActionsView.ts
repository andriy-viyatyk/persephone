import { CheckThinIcon, CopyThinIcon, OpenExternalThinIcon } from "../../theme/icons";
import { guard } from "../../core/utils/guard";
import { VanillaView } from "../../uikit/shared/vanilla-view";

/** How long a Copy button shows its check mark after a successful copy. */
const COPIED_FEEDBACK_MS = 1200;

export interface MarkdownBlockAction {
    kind: "copy" | "open";
    title: string;
    run: () => void | Promise<void>;
}

export interface MarkdownBlockActionsProps {
    actions: MarkdownBlockAction[];
}

const actionIcons = {
    copy: CopyThinIcon,
    open: OpenExternalThinIcon,
} as const;

/**
 * Hover toolbar of a rendered Markdown block (code block, Mermaid diagram, image). It sits on the
 * block's top-right corner, half over its top edge, and shows while the block is hovered; the
 * owning block positions it through its own stylesheet. A Copy button turns into a check mark for
 * a moment after the copy succeeds.
 */
export class MarkdownBlockActionsView extends VanillaView<MarkdownBlockActionsProps> {
    private readonly copiedTimers = new Set<ReturnType<typeof setTimeout>>();

    public constructor(props: MarkdownBlockActionsProps) {
        super(props, document.createElement("div"));
    }

    protected onMount(): void {
        this.root.className = "md-block-actions";
        this.root.dataset.name = "md-block-actions";
        for (const action of this.props.actions) this.root.append(this.createButton(action));
    }

    protected onDispose(): void {
        for (const timer of this.copiedTimers) clearTimeout(timer);
        this.copiedTimers.clear();
    }

    private createButton(action: MarkdownBlockAction): HTMLButtonElement {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "md-block-action";
        button.dataset.name = `md-block-${action.kind}`;
        button.title = action.title;
        button.setAttribute("aria-label", action.title);
        const setIcon = (copied: boolean): void => {
            const icon = copied ? CheckThinIcon : actionIcons[action.kind];
            button.replaceChildren(icon.createElement({ width: 14, height: 14 }));
        };
        setIcon(false);
        this.listen(button, "click", (event) => {
            event.stopPropagation();
            void guard(action.kind === "copy" ? "Failed to copy" : "Failed to open", async () => {
                await action.run();
                if (action.kind !== "copy" || this.isDisposed) return;
                setIcon(true);
                const timer = setTimeout(() => {
                    this.copiedTimers.delete(timer);
                    setIcon(false);
                }, COPIED_FEEDBACK_MS);
                this.copiedTimers.add(timer);
            });
        });
        return button;
    }
}
