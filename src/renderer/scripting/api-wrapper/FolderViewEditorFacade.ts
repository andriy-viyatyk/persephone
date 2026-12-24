import { EditorFacadeBase } from "./EditorFacadeBase";
import type { IFolderItem, IFolderViewEditor, IFolderViewMode } from "../../api/types/folder-view-editor";
import type { IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import type { CategoryEditorModel } from "../../editors/category/CategoryEditorModel";

const FOLDER_VIEW_ELEMENTS = [
    { name: "category-breadcrumb", purpose: "Breadcrumb of folders.", where: "folder toolbar, left" },
    { name: "folder-view-mode", purpose: "List or tile layout menu.", where: "search toolbar, right" },
] as const;

const FOLDER_VIEW_MEMBERS: readonly IAiMember[] = [
    { name: "providerType", kind: "property", summary: "Tree provider type." },
    { name: "providerName", kind: "property", summary: "Tree provider display name." },
    { name: "sourceUrl", kind: "property", summary: "Provider source URL." },
    { name: "rootPath", kind: "property", summary: "The provider root (e.g. the workspace folder), not the shown folder." },
    { name: "categoryPath", kind: "property", summary: "The folder currently shown." },
    { name: "selectedHref", kind: "property", summary: "The href of the item last opened or navigated to; not the set of selected rows." },
    {
        name: "items", kind: "property", summary: "IFolderItem[] of the shown folder; below the provider root it starts with a \"..\" row.",
        help: "IFolderItem: { id?, title, href, category, tags, isDirectory, size?, mtime?, imgSrc?, hasSubDirectories?, hasItems?, target?, icon? }. "
            + "Below the provider root the list starts with a \"..\" row (href = the parent folder; openItem on it goes up), "
            + "in every provider. An empty folder is [] at the root and only that row below it.",
    },
    { name: "itemCount", kind: "property", summary: "Number of items in the shown folder, the \"..\" row included." },
    {
        name: "viewMode", kind: "property", summary: "\"list\" or a \"tiles-*\" layout; read-only.",
        help: "No setter: click the folder-view-mode element, then menus[0].click(\"list\") or a tiles-* id. A subfolder without its own choice inherits the nearest parent's mode.",
    },
    { name: "listItems", kind: "method", signature: "listItems(): Promise<IFolderItem[] | undefined>", summary: "Same as items." },
    { name: "openItem", kind: "method", signature: "openItem(item: IFolderItem)", summary: "Open an item; navigates this page." },
    { name: "openCategory", kind: "method", signature: "openCategory(category)", summary: "Show another folder in this page." },
    { name: "refresh", kind: "method", signature: "refresh()", summary: "Reload the listing." },
];

export class FolderViewEditorFacade extends EditorFacadeBase<CategoryEditorModel> implements IAiVisible, IFolderViewEditor {
    constructor(
        private readonly editor: CategoryEditorModel,
        readonly id: "category-view",
        readonly name: string,
    ) {
        super(id, name);
        this.setEditor(editor);
    }

    get aiVision(): IAiVisionDescriptor {
        return this.describeEditor({
            kind: "FolderViewEditor",
            summary: "Folder View: browse a folder of a tree provider as a list or tiles.",
            members: FOLDER_VIEW_MEMBERS,
            identitySummaries: { id: "Editor id: category-view.", name: "Editor display name." },
            identityIndex: 0,
            help: "",
            elements: FOLDER_VIEW_ELEMENTS,
            summarize: () => ({
                kind: "FolderViewEditor",
                id: this.id,
                name: this.name,
                providerType: this.providerType,
                categoryPath: this.categoryPath,
                selectedHref: this.selectedHref,
                viewMode: this.viewMode,
            }),
        });
    }

    get providerType(): string | undefined { return this.editor.providerHost?.treeProvider?.type; }
    get providerName(): string | undefined { return this.editor.providerHost?.treeProvider?.displayName; }
    get sourceUrl(): string | undefined { return this.editor.providerHost?.treeProvider?.sourceUrl; }
    get rootPath(): string | undefined { return this.editor.providerHost?.treeProvider?.rootPath; }
    get categoryPath(): string | undefined {
        return this.editor.page ? this.editor.categoryPath : undefined;
    }
    get selectedHref(): string | undefined {
        return this.editor.providerHost?.selectionState.get().selectedHref ?? undefined;
    }
    get items(): Promise<readonly IFolderItem[] | undefined> { return this.listItems(); }
    get itemCount(): Promise<number | undefined> {
        return this.listItems().then(items => items?.length);
    }
    get viewMode(): IFolderViewMode | undefined {
        return this.editor.page && this.editor.providerHost?.treeProvider
            ? this.editor.viewMode
            : undefined;
    }

    listItems(): Promise<IFolderItem[] | undefined> {
        return this.editor.listItems();
    }

    openItem(item: IFolderItem): Promise<void> {
        return this.editor.openItem({ ...item, tags: [...item.tags] });
    }

    openCategory(category: string): Promise<void> {
        return this.editor.openCategory(category);
    }

    refresh(): Promise<void> {
        return this.editor.refresh();
    }
}
