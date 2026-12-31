import { buildRefsTree, BRANCHES_ROOT_VALUE, TAGS_ROOT_VALUE, REF_COLOR } from "../../components/git-tree";
import type { GitRefNode } from "../../components/git-tree/git-refs-tree";
import type { GitBranchesState } from "../../components/git-tree/GitBranchesModel";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { createTextElement } from "../../uikit/Text/text-style";
import { Tree, type TreeItem } from "@persephone-ui/core";
import type { MenuItem } from "../../core/events/context-menu";
import { addListMenu } from "../../uikit/shared/list-rows";
import { nameElement } from "../../uikit/shared/name-element";
import { createIconElement } from "../../uikit/shared/slots";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { GitTreeEditorModel } from "./GitTreeEditorModel";
import { createGitReadErrorLine } from "../../components/git-tree/git-read-error-line";
import { t } from "../../../shared/i18n/t";
import "../../uikit/Panel/Panel.css";
import "../../uikit/Text/Text.css";

const ICON_SIZE = 14;

function refIdPart(refName: string): string {
    return refName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "ref";
}

interface GitRefRow extends TreeItem {
    ref: GitRefNode;
    isCurrent: boolean;
}

/** One click shows the commit of a branch or tag, or opens a folder. */
class GitRefRows extends Tree<GitRefRow> {
    private readonly icons = new WeakMap<GitRefNode, Element>();

    protected override iconOf({ ref, isCurrent }: GitRefRow): Element | undefined {
        const icon = this.icons.get(ref) ?? createRefIcon(ref, isCurrent);
        if (icon) this.icons.set(ref, icon);
        return icon;
    }

    protected override showItem(element: HTMLElement, row: GitRefRow): void {
        super.showItem(element, row);
        element.querySelector<HTMLElement>(".pk-list-label")!.style.color = row.isCurrent ? REF_COLOR.head : "";
    }
}

function createRefIcon({ value, kind }: GitRefNode, isCurrent: boolean): Element | undefined {
    if (kind) {
        const color = isCurrent ? REF_COLOR.head : kind === "tag" ? REF_COLOR.tag : kind === "branch" ? REF_COLOR.branch : REF_COLOR.remote;
        return createIconElement(kind === "tag" ? "tag" : "git", { color });
    }
    if (value.startsWith("remote:")) return createIconElement("globe");
    return value.startsWith("localdir:") || value.startsWith("remotedir:") ? createIconElement("folder-open") : undefined;
}

export interface GitRefsViewProps {
    model: GitTreeEditorModel;
    show: "branches" | "tags";
}

/** Native branches/tags tree body for the merged Git secondary view. */
export class GitRefsView extends VanillaView<GitRefsViewProps> {
    private model: GitTreeEditorModel;
    private show: GitRefsViewProps["show"];
    private tree: GitRefRows | undefined;
    private unavailableHost: HTMLDivElement | undefined;
    private treeHost: HTMLDivElement | undefined;
    private refs: GitBranchesState["refs"];
    private gitOk: boolean;
    private expanded: Record<string, boolean> | undefined;
    private shownExpanded: Record<string, boolean> | undefined;
    private alphabetical: boolean;
    private currentBranch: string | undefined;
    private readonly errorLine = createGitReadErrorLine("git-refs-error");
    private lastProjection: {
        refs: GitBranchesState["refs"];
        alphabetical: boolean;
        currentBranch: string | undefined;
        show: GitRefsViewProps["show"];
    } | undefined;

    public constructor(props: GitRefsViewProps) {
        super(props, createPanelElement({
            direction: "column",
            flex: true,
            height: 0,
            overflow: "hidden",
        }));
        this.model = props.model;
        this.show = props.show;
        const branchState = props.model.branches.state.get();
        const editorState = props.model.state.get();
        this.refs = branchState.refs;
        this.gitOk = branchState.gitOk;
        this.expanded = editorState.branchesExpanded;
        this.alphabetical = !!editorState.branchesAlphabetical;
        this.currentBranch = this.refs.current;
    }

    protected onMount(): void {
        this.unavailableHost = createPanelElement({ padding: "md" }, [
            createTextElement(t("git.gitUnavailable"), { color: "light" }),
        ]);
        this.treeHost = createPanelElement({
            direction: "column",
            flex: true,
            height: 0,
            overflow: "hidden",
        });
        this.root.append(this.errorLine.element, this.unavailableHost, this.treeHost);

        this.tree = nameElement(this.child(new GitRefRows({
            compact: true,
            selectable: false,
            empty: t(this.show === "branches" ? "git.noBranches" : "git.noTags"),
            onOpen: ({ ref }) => {
                if (ref.kind) this.model.revealRef(ref.refName, ref.kind);
            },
            onExpandedChange: (expanded) => this.model.setBranchesExpanded(Object.fromEntries(expanded.map((value) => [value, true]))),
        })), "tree", this.show === "branches" ? "git-branches-tree" : "git-tags-tree");
        this.treeHost.append(this.tree.mount());
        this.own(addListMenu(this.tree, (row) => row && this.getContextMenu(row.ref)));
        this.bind(
            this.model.branches.state,
            (state) => ({ refs: state.refs, gitOk: state.gitOk, error: state.error }),
            (state) => {
                this.errorLine.set(state.error);
                this.refs = state.refs;
                this.gitOk = state.gitOk;
                this.currentBranch = state.refs.current;
                this.updateTree();
            },
        );
        this.bind(
            this.model.state,
            (state) => ({
                expanded: state.branchesExpanded,
                alphabetical: !!state.branchesAlphabetical,
            }),
            (state) => {
                this.expanded = state.expanded;
                this.alphabetical = state.alphabetical;
                this.updateTree();
            },
        );
        this.setUnavailable(!this.gitOk);
    }

    protected onUpdate(props: GitRefsViewProps): void {
        this.model = props.model;
        this.show = props.show;
        this.updateTree();
    }

    protected onDispose(): void {
        this.tree = undefined;
        this.unavailableHost = undefined;
        this.treeHost = undefined;
    }

    private updateTree(): void {
        const projectionChanged = !this.lastProjection
            || this.lastProjection.refs !== this.refs
            || this.lastProjection.alphabetical !== this.alphabetical
            || this.lastProjection.currentBranch !== this.currentBranch
            || this.lastProjection.show !== this.show;
        if (projectionChanged) {
            this.tree?.update({ items: this.buildRows() });
            this.lastProjection = {
                refs: this.refs,
                alphabetical: this.alphabetical,
                currentBranch: this.currentBranch,
                show: this.show,
            };
        }
        if (this.shownExpanded !== this.expanded || projectionChanged) {
            this.shownExpanded = this.expanded;
            const expanded = this.expanded ?? { [BRANCHES_ROOT_VALUE]: true };
            this.tree?.update({ expanded: Object.keys(expanded).filter((value) => expanded[value]) });
        }
        this.setUnavailable(!this.gitOk);
    }

    private setUnavailable(unavailable: boolean): void {
        if (!this.unavailableHost || !this.treeHost) return;
        this.unavailableHost.hidden = !unavailable;
        this.unavailableHost.style.display = unavailable ? "" : "none";
        this.treeHost.hidden = unavailable;
        this.treeHost.style.display = unavailable ? "none" : "";
    }

    private buildRows(): GitRefRow[] {
        const roots = buildRefsTree(this.refs, this.alphabetical);
        const shown = this.show === "branches"
            ? roots.filter((root) => root.value !== TAGS_ROOT_VALUE)
            : roots.find((root) => root.value === TAGS_ROOT_VALUE)?.items ?? [];
        const current = this.currentBranch ? `local:${this.currentBranch}` : undefined;
        const createRow = (ref: GitRefNode): GitRefRow => ({
            value: ref.value,
            label: ref.label,
            tooltip: ref.refName,
            ref,
            isCurrent: ref.value === current,
            items: ref.items?.map(createRow),
        });
        return shown.map(createRow);
    }

    private readonly getContextMenu = (node: GitRefNode): MenuItem[] | undefined => {
        const { kind, refName } = node;
        if (kind === "branch" && refName) {
            const isCurrent = refName === this.currentBranch;
            return [{
                id: `switch-to-branch-${refIdPart(refName)}`,
                label: t(isCurrent ? "git.switchCurrentBranch" : "git.switchToBranch", { name: refName }),
                icon: createIconElement("git", { width: ICON_SIZE, height: ICON_SIZE }),
                disabled: isCurrent,
                onClick: () => void this.model.switchTo({ type: "branch", name: refName }),
            }];
        }
        if (kind === "remote-branch" && refName) {
            return [{
                id: `switch-to-remote-branch-${refIdPart(refName)}`,
                label: t("git.switchToRemoteBranch", { name: refName }),
                icon: createIconElement("globe", { width: ICON_SIZE, height: ICON_SIZE }),
                onClick: () => void this.model.switchTo({ type: "remote", ref: refName }),
            }];
        }
        if (kind === "tag" && refName) {
            return [{
                id: `switch-to-tag-${refIdPart(refName)}`,
                label: t("git.switchToTagCommit", { name: refName }),
                icon: createIconElement("tag", { width: ICON_SIZE, height: ICON_SIZE }),
                onClick: () => void this.model.switchTo({ type: "tag", name: refName }),
            }];
        }
        return undefined;
    };
}
