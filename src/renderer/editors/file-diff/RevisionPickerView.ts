import { createContentsElement } from "../../uikit/shared/create-contents-element";
import { ButtonView, type ButtonViewProps } from "../../uikit/Button/ButtonView";
import { PopoverView } from "../../uikit/Popover/PopoverView";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { GitTreeView, type GitTreeProps } from "../../components/git-tree/GitTreeView";
import { syntheticCommitRow, type GitCommitRow } from "../../components/git-tree/swimlane-layout";
import type { GitTreeModel } from "../../components/git-tree/GitTreeModel";
import type { RevSel } from "./FileDiffEditor";
import { t, untranslated } from "../../../shared/i18n/t";
import { nextElementId } from "../../uikit/shared/element-id";

export interface RevisionPickerViewProps {
    /** Which diff side this picker controls. `from` (left) omits the "Unstaged" option. */
    side: "from" | "to";
    /** The editor-owned, file-scoped commit-list model for this side. */
    picker: GitTreeModel;
    /** Current selection (drives the button label + commit highlight). */
    value: RevSel;
    /** Whether to offer the "Staged" option (hidden when the file has no staged changes). */
    showStaged: boolean;
    onPick: (sel: RevSel) => void;
}

function labelFor(selection: RevSel): string {
    switch (selection.kind) {
        case "unstaged": return t("git.unstaged");
        case "staged": return t("git.staged");
        case "head": return untranslated("HEAD");
        case "commit": return selection.shortHash;
    }
}

class RevisionPickerContentView extends VanillaView<GitTreeProps> {
    private tree: GitTreeView | undefined;

    public constructor(props: GitTreeProps) {
        super(props, createPanelElement({
            direction: "column",
            gap: "xs",
            padding: "xs",
            width: 460,
        }));
    }

    protected onMount(): void {
        const heightPanel = createPanelElement({ direction: "column", height: 280 });
        const flexPanel = createPanelElement({ direction: "column", flex: 1, height: 0 });
        const tree = this.child(new GitTreeView(this.props));
        this.tree = tree;
        flexPanel.append(tree.root);
        heightPanel.append(flexPanel);
        this.root.append(heightPanel);
        tree.mount();
    }

    protected onUpdate(props: GitTreeProps): void {
        this.tree?.update(props);
    }

    protected onDispose(): void {
        // The GitTreeModel belongs to FileDiffEditor and is deliberately borrowed here.
        this.tree = undefined;
    }
}

export class RevisionPickerView extends VanillaView<RevisionPickerViewProps> {
    private readonly button: ButtonView;
    private readonly popover: PopoverView;
    /** Lives while the popover is open, and belongs to it. */
    private content: RevisionPickerContentView | undefined;

    public constructor(props: RevisionPickerViewProps) {
        super(props, createContentsElement());
        this.button = this.child(new ButtonView(this.buttonProps(props)));
        this.button.root.dataset.id = nextElementId("file-diff-picker");
        this.popover = this.child(new PopoverView({
            name: `file-diff-picker-${props.side}-popover`,
            button: this.button.root,
            onOpen: () => { void this.props.picker.ensureLoaded(); },
            onClose: () => { this.content = undefined; },
            view: () => this.content = new RevisionPickerContentView(this.contentProps(this.props)),
        }));
        this.root.append(this.button.root);
    }

    protected onMount(): void {
        this.button.mount();
    }

    protected onUpdate(props: RevisionPickerViewProps): void {
        this.button.update(this.buttonProps(props));
        this.content?.update(this.contentProps(props));
    }

    private readonly pick = (hash: string): void => {
        const leadingRows = this.makeLeadingRows(this.props);
        const leading = leadingRows.find((row) => row.hash === hash);
        if (leading) this.props.onPick({ kind: leading.recordType } as RevSel);
        else this.props.onPick({ kind: "commit", hash, shortHash: hash.slice(0, 7) });
        this.popover.close();
    };

    private buttonProps(props: RevisionPickerViewProps): ButtonViewProps {
        return {
            name: `file-diff-picker-${props.side}`,
            size: "small",
            variant: "quiet",
            children: labelFor(props.value),
        };
    }

    private contentProps(props: RevisionPickerViewProps): GitTreeProps {
        const leadingRows = this.makeLeadingRows(props);
        return {
            model: props.picker,
            compact: true,
            leadingRows,
            selectedHash: this.selectedHash(props.value, leadingRows),
            onSelectCommit: this.pick,
        };
    }

    private makeLeadingRows(props: RevisionPickerViewProps): GitCommitRow[] {
        const rows: GitCommitRow[] = [];
        if (props.side === "to") rows.push(syntheticCommitRow("unstaged", "Unstaged changes"));
        if (props.showStaged) rows.push(syntheticCommitRow("staged", "Staged changes"));
        return rows;
    }

    private selectedHash(value: RevSel, leadingRows: GitCommitRow[]): string | undefined {
        if (value.kind === "commit") return value.hash;
        return leadingRows.find((row) => row.recordType === value.kind)?.hash;
    }
}

