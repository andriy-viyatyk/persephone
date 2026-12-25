import type { IElementHighlights } from "./element-highlights";
export interface IFolderItem {
    readonly id?: string;
    readonly title: string;
    readonly href: string;
    readonly category: string;
    readonly tags: readonly string[];
    readonly isDirectory: boolean;
    readonly size?: number;
    readonly mtime?: string;
    readonly imgSrc?: string;
    readonly hasSubDirectories?: boolean;
    readonly hasItems?: boolean;
    readonly target?: string;
    readonly icon?: string;
}

export type IFolderViewMode =
    | "list"
    | "tiles-landscape"
    | "tiles-landscape-big"
    | "tiles-portrait"
    | "tiles-portrait-big";

export interface IFolderViewEditor extends IElementHighlights {
    readonly id: "category-view";
    readonly name: string;
    readonly providerType: string | undefined;
    readonly providerName: string | undefined;
    readonly sourceUrl: string | undefined;
    readonly rootPath: string | undefined;
    readonly categoryPath: string | undefined;
    /** The href of the item last opened or navigated to; not the set of selected rows. */
    readonly selectedHref: string | undefined;
    /**
     * Below the provider root the list starts with a ".." row (href = the parent folder; openItem on it
     * goes up), in every provider. An empty folder is [] at the root and only that row below it.
     */
    readonly items: Promise<readonly IFolderItem[] | undefined>;
    readonly itemCount: Promise<number | undefined>;
    readonly viewMode: IFolderViewMode | undefined;

    listItems(): Promise<IFolderItem[] | undefined>;
    openItem(item: IFolderItem): Promise<void>;
    openCategory(category: string): Promise<void>;
    refresh(): Promise<void>;
}
