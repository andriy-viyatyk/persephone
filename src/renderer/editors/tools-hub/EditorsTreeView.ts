import { t } from "../../../shared/i18n/t";
import { app } from "../../api/app";
import { boardRegistry } from "../../api/boards/board-registry";
import { boardLifecycle } from "../../api/boards/board-lifecycle";
import { ui } from "../../api/ui";
import { listBoardUpdates, runBoardUpdate } from "../../api/boards/board-updates";
import { publishedBoards } from "../../api/boards/published-boards";
import { boardGitCatalog } from "../../api/boards/board-git-catalog";
import { settings } from "../../api/settings/settings";
import type { AppSettingsKey } from "../../api/settings/settings-schema";
import { createLinkData } from "../../../shared/link-data";
import { encodePersephoneBoardLink } from "../../content/persephone-board-link";
import { buildRootsTree, type RootsTreeNode } from "../../components/roots-tree-build";
import { boardIdentity } from "../board/board-identity";
import { createBoardShortcut } from "../board/board-shortcut";
import { createFolderIconElement } from "../../components/icons/icon-elements";
import { fpBasename, fpDirname } from "../../core/utils/file-path";
import { BoardRoot } from "../../../shared/board/board-root";
import { toClipboard } from "../../api/clipboard";
import { TraitTypeId, getTraitDragData, hasTraitDragData, setTraitDragData } from "../../core/traits";
import { searchWords, Tree, type TreeItem } from "@persephone-ui/core";
import { addListMenu } from "../../uikit/shared/list-rows";
import { nameElement } from "../../uikit/shared/name-element";
import { createIconElement } from "../../uikit/shared/slots";
import type { MenuItem } from "../../core/events/context-menu";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { editorCategories, type CategoryRef } from "../../api/editor-categories";
import { getCreatableItemLabel, getCreatableItems, getDisabledBundledBoardItems, type CreatableItem } from "../../api/creatable-items";
import { createCreatableItemIcon } from "./creatable-item-icon";
import { getPlatformFeature } from "../../../shared/platform-features";
import "./EditorsTreeView.css";

interface BuiltinEditorNode {
    kind: "builtin";
    value: string;
    label: string;
    item: CreatableItem;
    disabled?: boolean;
}

type EditorTreeNode =
    | { kind: "builtin-root"; value: "builtin-root"; label: string; items: BuiltinEditorNode[] }
    | BuiltinEditorNode
    | RootsTreeNode<"board">;

interface EditorRow extends TreeItem {
    node: EditorTreeNode;
}

/** One click opens an editor or a board, or a folder. */
class EditorRows extends Tree<EditorRow> {
    private readonly icons = new WeakMap<EditorTreeNode, Element>();
    private filterText = "";

    /** Only what has these words in its name, with the folders that hold it. */
    public setFilter(text: string): void {
        this.filterText = text;
        this.update({ items: this.props.items });
    }

    protected override wordsOf(): string[] {
        return searchWords(this.filterText);
    }

    protected override iconOf({ node }: EditorRow): Element | undefined {
        const icon = this.icons.get(node) ?? createNodeIcon(node);
        if (icon) this.icons.set(node, icon);
        return icon;
    }
}

function createNodeIcon(node: EditorTreeNode): Element | undefined {
    switch (node.kind) {
        case "builtin": return createCreatableItemIcon(node.item);
        case "board": return boardIdentity.glyph(node.root, 16);
        case "folder": return createFolderIconElement();
    }
    return undefined;
}

export interface EditorsTreeViewProps { onClose?: () => void; onNewCategory?: (categoryId: string) => void }

export class EditorsTreeView extends VanillaView<EditorsTreeViewProps> {
    private tree: EditorRows | undefined;

    public constructor(props: EditorsTreeViewProps = {}) {
        super(props);
        this.root.dataset.type = "editors-tree-view";
        this.root.dataset.name = "editors-tree";
    }

    protected onMount(): void {
        this.listen(this.root, "dragenter", this.handleUncategorizeDrag);
        this.listen(this.root, "dragover", this.handleUncategorizeDrag);
        this.listen(this.root, "drop", this.handleUncategorizeDrop);
        this.tree = nameElement(this.child(new EditorRows({
            compact: true,
            selectable: false,
            expanded: "all",
            draggable: ({ node }) => this.refFor(node) !== undefined,
            onDragStart: ({ node }, event) => this.startDrag(node, event),
            onOpen: ({ node }) => this.open(node),
        })), "tree", "editors-tree");
        this.root.append(this.tree.mount());
        this.own(addListMenu(this.tree, (row) => row && this.contextMenu(row.node)));
        this.own(boardRegistry.subscribeMembership(this.refresh));
        this.own(publishedBoards.subscribeCatalog(this.refresh));
        this.own(boardGitCatalog.subscribe(this.refresh));
        const settingsKeys = ["browser-profiles", "editor-categories"] as const satisfies readonly AppSettingsKey[];
        for (const key of settingsKeys) this.own(settings.watch(key, this.refresh));
        this.own(boardIdentity.onChanged((event) => {
            if (event.kind === "text") this.refresh();
        }));
        void boardRegistry.load().then(this.refresh, this.refresh);
        this.refresh();
    }

    protected onUpdate(): void { this.refresh(); }

    private readonly refresh = (): void => {
        this.tree?.update({ items: this.createRows() });
    };

    public setFilter(text: string): void {
        this.tree?.setFilter(text);
    }

    private trailingOf(node: EditorTreeNode): Element | undefined {
        const ref = this.refFor(node);
        const category = ref && editorCategories.categoryOf(ref);
        const boardRoot = node.kind === "board" ? node.root : undefined;
        const update = boardRoot
            ? listBoardUpdates().find((candidate) => BoardRoot.from(candidate.root).equals(boardRoot))
            : undefined;
        if (!category && !update) return undefined;
        const text = document.createElement("span");
        text.dataset.part = "row-trailing";
        if (category) {
            const chip = document.createElement("span");
            chip.dataset.part = "category-label";
            chip.textContent = category.id === "top" ? t("shell.editorCategoryTop") : category.name;
            text.append(chip);
        }
        if (update) {
            const updateButton = document.createElement("button");
            updateButton.type = "button";
            updateButton.dataset.name = "editor-tree-board-update";
            updateButton.textContent = t("shell.update");
            updateButton.title = t("shell.updateBoard", { version: update.latestVersion });
            updateButton.addEventListener("click", (event) => {
                event.stopPropagation();
                void runBoardUpdate(update).then(this.refresh);
            });
            text.append(updateButton);
        }
        return text;
    }

    private startDrag(node: EditorTreeNode, event: DragEvent): void {
        const ref = this.refFor(node);
        event.stopPropagation();
        if (!ref || !event.dataTransfer) return;
        event.dataTransfer.clearData("text/plain"); // a text would be put into an editor that it is dropped on
        setTraitDragData(event.dataTransfer, TraitTypeId.PinnedEditor, { kind: "source", ref });
    }

    private readonly handleUncategorizeDrag = (event: Event): void => {
        const dragEvent = event as DragEvent;
        const dataTransfer = dragEvent.dataTransfer;
        if (!hasTraitDragData(dataTransfer)) return;
        const payload = getTraitDragData(dataTransfer);
        if (payload?.typeId !== TraitTypeId.PinnedEditor || !isEditorCategoryDragData(payload.data)) return;
        dragEvent.preventDefault();
        dataTransfer.dropEffect = "move";
    };

    private readonly handleUncategorizeDrop = (event: Event): void => {
        const dragEvent = event as DragEvent;
        const payload = dragEvent.dataTransfer && getTraitDragData(dragEvent.dataTransfer);
        if (payload?.typeId !== TraitTypeId.PinnedEditor || !isEditorCategoryDragData(payload.data)) return;
        dragEvent.preventDefault();
        dragEvent.stopPropagation();
        editorCategories.unassign(payload.data.ref);
    };

    private createRows(): EditorRow[] {
        const builtins: BuiltinEditorNode[] = [
            ...getCreatableItems(settings.get("browser-profiles")).map((item) => ({
                kind: "builtin" as const, value: item.id, label: getCreatableItemLabel(item), item,
            })),
            ...getDisabledBundledBoardItems().map((item) => ({
                kind: "builtin" as const, value: `disabled:${item.id}`, label: getCreatableItemLabel(item), item, disabled: true,
            })),
        ];
        const nodes = buildRootsTree(
            boardRegistry.roots("trusted").map(root => ({
                root,
                label: boardIdentity.displayName(root, fpBasename(root)),
            })),
            undefined,
            { leafKind: "board", leafIdPrefix: "board:" },
        );
        const items: EditorTreeNode[] = [
            { kind: "builtin-root", value: "builtin-root", label: t("shell.editorCategoryBuiltinRoot"), items: builtins },
            ...nodes,
        ];
        const createRow = (node: EditorTreeNode): EditorRow => ({
            value: node.value,
            label: node.label,
            node,
            disabled: node.kind === "builtin" && node.disabled,
            trailing: () => this.trailingOf(node) ?? "",
            items: "items" in node ? node.items?.map(createRow) : undefined,
        });
        return items.map(createRow);
    }

    private refFor(node: EditorTreeNode): CategoryRef | undefined {
        if (node.kind === "builtin" && !node.disabled) return { kind: "editor", id: node.item.id };
        // Every trusted board can join a category, file-associated ones included: they all open
        // without a file from this page, so they can from the + popover too.
        if (node.kind === "board" && node.root) return { kind: "board", root: node.root };
        return undefined;
    }

    private open(node: EditorTreeNode): void {
        if (node.kind === "builtin") {
            if (node.disabled) return;
            node.item.create();
        } else if (node.kind === "board" && node.root) {
            void app.events.openRawLink.sendAsync(createLinkData(encodePersephoneBoardLink(node.root), { explorerRoot: fpDirname(node.root) }));
        }
        this.props.onClose?.();
    }

    private contextMenu(node: EditorTreeNode): MenuItem[] | undefined {
        const ref = this.refFor(node);
        const items: MenuItem[] = node.kind === "builtin"
            ? [...(getBundledBoardContextMenu(node.item) ?? [])]
            : node.kind === "board" && node.root ? this.boardContextItems(node.root) : [];
        if (ref) {
            const categories = editorCategories.categories();
            const assigned = editorCategories.categoryOf(ref);
            items.unshift({
                label: t("shell.editorCategoryAddTo"),
                startGroup: true,
                items: [
                    ...categories.map((category) => ({
                        label: category.id === "top" ? t("shell.editorCategoryTop") : category.name,
                        selected: assigned?.id === category.id,
                        onClick: () => editorCategories.assign(ref, category.id),
                    })),
                    ...(this.props.onNewCategory ? [{
                        label: t("shell.editorCategoryNewAndAssign"),
                        startGroup: true,
                        onClick: () => {
                            const category = editorCategories.create("");
                            editorCategories.assign(ref, category.id);
                            this.props.onNewCategory?.(category.id);
                        },
                    }] : []),
                    ...(assigned ? [{ label: t("shell.editorCategoryRemoveItem"), onClick: () => editorCategories.unassign(ref), startGroup: true }] : []),
                ],
            });
        }
        return items.length ? items : undefined;
    }

    private boardContextItems(root: string): MenuItem[] {
        const update = listBoardUpdates().find((item) => BoardRoot.from(item.root).equals(root));
        const items: MenuItem[] = [];
        if (update) items.push({ label: t("shell.updateBoard", { version: update.latestVersion }), onClick: () => { void runBoardUpdate(update).then(this.refresh); } });
        items.push({ label: t("shell.copyBoardPath"), onClick: () => toClipboard(root) });
        items.push({ label: t("shell.openBoardFolder"), onClick: () => { void app.pages.openPath(root); } });
        if (getPlatformFeature("desktop.boardShortcut").available) items.push({
            id: "create-board-shortcut",
            label: t("shell.createBoardShortcut"),
            onClick: () => { void createBoardShortcut(root); },
            startGroup: true,
        });
        items.push({
            label: t("common.remove"),
            startGroup: true,
            onClick: () => {
                void boardLifecycle.unregister(root).then((removed) => {
                    if (removed) void ui.notify(t("shell.removedFromTrustedBoards"), "info");
                });
            },
        });
        return items;
    }
}

function isEditorCategoryDragData(value: unknown): value is { kind: "source" | "category-item"; ref: CategoryRef } {
    if (!value || typeof value !== "object") return false;
    const data = value as { kind?: unknown; ref?: unknown };
    return (data.kind === "source" || data.kind === "category-item") && editorCategories.isRef(data.ref);
}

function getBundledBoardContextMenu(item: CreatableItem): MenuItem[] | undefined {
    if (!item.bundledBoardId) return undefined;
    if (item.enable) {
        return [{
            label: t("shell.enable"),
            icon: createIconElement("check", { width: 14, height: 14 }),
            onClick: item.enable,
        }];
    }
    if (!item.disable) return undefined;
    return [{
        label: t("shell.disable"),
        icon: createIconElement("remove", { width: 14, height: 14 }),
        onClick: item.disable,
    }];
}
