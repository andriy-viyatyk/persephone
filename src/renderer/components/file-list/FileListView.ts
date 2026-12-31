import { List, type ListItem } from "@persephone-ui/core";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { addListMenu } from "../../uikit/shared/list-rows";
import { nameElement } from "../../uikit/shared/name-element";
import { t } from "../../../shared/i18n/t";
import { focusAfterPaint } from "../../core/utils/scheduling";
import { createFileRowIconElement, subscribeFileIconElements } from "../icons/icon-elements";
import type { FileListItem, FileListProps } from "./FileList";

interface FileRow extends ListItem {
    file: FileListItem;
}

/** Files below each other; a click opens one. `showSearch` puts a search above them until Escape is pressed. */
export class FileListView extends VanillaView<FileListProps> {
    private readonly list: List<FileRow>;
    private sourceItems: FileListItem[] | undefined;
    private isSearching = false;
    private searchFocusDisposer: (() => void) | undefined;

    public constructor(props: FileListProps) {
        const list = new List<FileRow>({ compact: true, selectable: false, empty: t("menus.noFiles") });
        super(props, list.root);
        this.list = nameElement(this.child(list), "file-list", "file-list");
        this.own(() => this.searchFocusDisposer?.());
    }

    protected onMount(): void {
        this.show(this.props);
        this.list.update({ onOpen: ({ file }) => this.props.onClick(file) });
        this.list.mount();
        this.own(addListMenu(this.list, (row) => row && this.props.getContextMenu?.(row.file)));
        this.own(subscribeFileIconElements(() => {
            this.sourceItems = undefined;
            this.show(this.props);
        }));
        this.listen(this.root, "keydown", (event) => {
            if (event.key !== "Escape" || !this.isSearching) return;
            event.preventDefault();
            event.stopPropagation();
            this.hideSearch();
            this.list.focus();
        });
        this.listen(this.root, "focusout", (event) => {
            const { searchInput } = this;
            const isInside = event.relatedTarget instanceof Node && this.root.contains(event.relatedTarget);
            if (this.isSearching && !isInside && event.target === searchInput && searchInput?.value === "") this.hideSearch();
        });
    }

    protected onUpdate(props: FileListProps): void {
        this.show(props);
    }

    private show({ items, small, selectedPath, getTrailing }: FileListProps): void {
        this.list.update({ size: small ? "small" : undefined, value: selectedPath ?? null });
        if (items === this.sourceItems) return;
        this.sourceItems = items;
        this.list.update({
            items: items.map((file) => ({
                value: file.filePath,
                label: file.title,
                icon: createFileRowIconElement(file),
                tooltip: file.filePath,
                trailing: getTrailing && (() => getTrailing(file) ?? ""),
                file,
            })),
        });
    }

    private get searchInput(): HTMLInputElement | null {
        return this.root.querySelector<HTMLInputElement>(".pk-list-search > input");
    }

    public showSearch(): void {
        this.isSearching = true;
        this.list.update({ search: true });
        this.searchFocusDisposer?.();
        const { searchInput } = this;
        if (!searchInput) return;
        searchInput.dataset.name = "file-list-search-input";
        // MenuBar reveals the containing sidebar with a 10 ms transition, so visibility is not
        // proven when the synchronously inserted search input is ready.
        this.searchFocusDisposer = focusAfterPaint(searchInput);
    }

    private hideSearch(): void {
        this.isSearching = false;
        this.list.update({ search: undefined });
    }
}
