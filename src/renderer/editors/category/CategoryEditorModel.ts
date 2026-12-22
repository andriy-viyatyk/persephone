import { EditorId } from "../../../shared/editor-ids";
import { TComponentState, TOneState } from "../../core/state/state";
import { app } from "../../api/app";
import type { ITreeProvider, ITreeProviderItem, ILink } from "../../api/types/io.tree";
import { folderViewModeService } from "./FolderViewModeService";
import { isSessionOnlyPage } from "../../api/pages/page-session-privacy";
import {
    EditorModel as EditorModelClass,
    type EditorModelInstance,
    type EditorStateBase,
} from "../base/EditorModel";
import { createFolderIconElement } from "../../components/icons/icon-elements";
import { fpBasename, fpNormalizeForCompare } from "../../core/utils/file-path";
import { TREE_PROVIDER_HOST_TRAIT } from "../base/tree-provider-host";
import type { ITreeProviderHost } from "../base/tree-provider-host";
import { createLinkData } from "../../../shared/link-data";
import { editorRegistry } from "../base/editorRegistry";
import type { IPageHost } from "../../api/pages/IPageHost";
import type { CategoryViewMode } from "../../components/tree-provider/CategoryViewModel";
import {
    decodeCategoryLink,
    encodeCategoryLink,
    type ITreeProviderLink,
} from "../../content/tree-providers/tree-provider-link";
import { isParentRowOf, parentRowFor } from "../../content/tree-providers/parent-row";
import { treeActionPolicy } from "../../content/tree-providers/tree-provider-capabilities";
import type { ComponentQueueEvent } from "../../core/state/ComponentQueue";

export interface CategoryEditorModelState extends EditorStateBase {
}

export function getDefaultCategoryEditorModelState(): CategoryEditorModelState {
    return {
        id: crypto.randomUUID(),
        title: "",
        modified: false,
        filePath: "",
    };
}

export interface CategoryTreeProviderHostPair {
    readonly editor: EditorModelInstance;
    readonly host: ITreeProviderHost;
    readonly treeProvider: ITreeProvider | null;
    readonly selectionState: ITreeProviderHost["selectionState"];
}

const categoryTreeProviderHostPairs = new WeakMap<EditorModelInstance, CategoryTreeProviderHostPair>();

function createTreeProviderHostPair(
    editor: EditorModelInstance,
    host: ITreeProviderHost,
): CategoryTreeProviderHostPair {
    const existing = categoryTreeProviderHostPairs.get(editor);
    if (existing?.host === host) return existing;
    const pair: CategoryTreeProviderHostPair = {
        editor,
        host,
        get treeProvider() { return host.provider; },
        get selectionState() { return host.selectionState; },
    };
    categoryTreeProviderHostPairs.set(editor, pair);
    return pair;
}

function findTreeProviderHost(
    secondaryViews: EditorModelInstance[],
    type: string,
    sourceUrl: string,
): CategoryTreeProviderHostPair | null {
    for (const editor of secondaryViews) {
        const host = editor.traits.get(TREE_PROVIDER_HOST_TRAIT);
        if (!host) continue;
        const provider = host.provider;
        if (provider && provider.type === type && provider.sourceUrl === sourceUrl) {
            return createTreeProviderHostPair(editor, host);
        }
    }
    return null;
}

function pathContainsFolder(rootPath: string, folderPath: string): boolean {
    const normalizedRoot = fpNormalizeForCompare(rootPath);
    const normalizedFolder = fpNormalizeForCompare(folderPath);
    if (normalizedRoot === normalizedFolder) return true;
    const separator = normalizedRoot.endsWith("/") ? "" : "/";
    return normalizedFolder.startsWith(normalizedRoot + separator);
}

/** Build a filesystem Category link that preserves the page's matching tree provider. */
export function buildFolderCategoryLink(page: IPageHost, anchorFolder: string): ITreeProviderLink {
    for (const editor of page.panelEditors) {
        const host = editor.traits.get(TREE_PROVIDER_HOST_TRAIT);
        if (!host) continue;
        const provider = host.provider;
        if (!provider || !pathContainsFolder(provider.rootPath, anchorFolder)) continue;
        return {
            type: provider.type,
            url: provider.sourceUrl,
            category: anchorFolder,
        };
    }
    return { type: "file", url: anchorFolder, category: anchorFolder };
}

export function newCategoryEditorModelForFolder(page: IPageHost, anchorFolder: string): CategoryEditorModel {
    const model = new CategoryEditorModel();
    model.initFromLink(buildFolderCategoryLink(page, anchorFolder));
    return model;
}

function copyItem(item: ILink): ILink {
    return {
        ...item,
        tags: [...item.tags],
    };
}

/** Request to the mounted view: list the shown folder again. */
export type CategoryViewRequest = { type: "reload" };

export class CategoryEditorModel extends EditorModelClass<CategoryEditorModelState, ComponentQueueEvent, CategoryViewRequest> {
    /** Editor identity. Matches `EditorDescriptor.editorId`. */
    readonly editorId = EditorId.categoryView;

    noLanguage = true;

    readonly viewModeState = new TOneState<CategoryViewMode>("list");
    private viewModePath: string | undefined;
    private viewModeGeneration = 0;
    private disposed = false;

    constructor(state?: TComponentState<CategoryEditorModelState>) {
        super(state ?? new TComponentState(getDefaultCategoryEditorModelState()));
        this.own(this.state.subscribe(
            () => this.syncViewModeLoad(),
            (currentState) => currentState.filePath,
        ));
        this.own(() => {
            this.disposed = true;
            this.viewModeGeneration++;
        });
        this.syncViewModeLoad();
    }

    getIconElement = (): HTMLElement => {
        const wrapper = document.createElement("span");
        wrapper.style.display = "inline-block";
        wrapper.style.transform = "translate(-2px, -3px)";
        wrapper.append(createFolderIconElement());
        return wrapper;
    };

    /** Decoded category path from the tree-category:// link in filePath. */
    get categoryPath(): string | undefined {
        const link = this.decodedLink;
        return link?.category;
    }

    /** The category folder this editor represents, when its link is a local
     *  filesystem category that can participate in folder resolution. */
    get folderAnchor(): string | undefined {
        const link = this.decodedLink;
        return link?.type === "file" ? link.category : undefined;
    }

    findCompatibleEditors(): string[] {
        const anchorFolder = this.folderAnchor;
        return anchorFolder ? editorRegistry.getFolderEditors(anchorFolder) : [];
    }

    get providerHost(): CategoryTreeProviderHostPair | null {
        const page = this.page;
        const link = this.decodedLink;
        return page && link ? findTreeProviderHost(page.panelEditors, link.type, link.url) : null;
    }

    get viewMode(): CategoryViewMode {
        const categoryPath = this.categoryPath;
        if (!this.providerHost?.host.provider || categoryPath === undefined) return "list";
        return this.viewModeState.get();
    }

    setViewMode(mode: CategoryViewMode): void {
        const categoryPath = this.categoryPath ?? "";
        this.viewModeState.set(mode);
        // A category name of a session-only page comes from private content; it is not saved.
        if (!isSessionOnlyPage(this.page)) void folderViewModeService.setViewMode(categoryPath, mode);
    }

    private syncViewModeLoad(): void {
        const categoryPath = this.categoryPath ?? "";
        if (categoryPath === this.viewModePath) return;
        this.viewModePath = categoryPath;
        this.viewModeState.set("list");
        const generation = ++this.viewModeGeneration;
        void folderViewModeService.getViewMode(categoryPath).then((viewMode) => {
            if (
                this.disposed
                || generation !== this.viewModeGeneration
                || categoryPath !== (this.categoryPath ?? "")
            ) return;
            this.viewModeState.set(viewMode);
        });
    }

    async listItems(): Promise<ILink[] | undefined> {
        const provider = this.providerHost?.host.provider;
        const categoryPath = this.categoryPath;
        if (!provider || categoryPath === undefined) return undefined;
        const items = await provider.list(categoryPath);
        const parent = parentRowFor(provider, categoryPath);
        return (parent ? [parent, ...items] : items).slice(0, 200).map(copyItem);
    }

    selectItem(item: ITreeProviderItem): void {
        const host = this.providerHost;
        if (host) host.host.selectionState.update((state) => { state.selectedHref = item.href; });
    }

    async openItem(item: ITreeProviderItem): Promise<void> {
        const host = this.providerHost;
        const page = this.page;
        const provider = host?.host.provider;
        if (!page || !host || !provider) throw new Error("Folder View action unavailable: no provider host is attached.");
        const up = isParentRowOf(provider, this.categoryPath ?? provider.rootPath, item);
        // A board/archive parent path is not an item href, so only the local tree selects it.
        if (!up || treeActionPolicy(provider).localFilesystem) {
            host.host.selectionState.update((state) => { state.selectedHref = item.href; });
        }
        const url = up
            ? encodeCategoryLink({ type: provider.type, url: provider.sourceUrl, category: item.href })
            : provider.getNavigationUrl(item) ?? item.href;
        await app.events.openRawLink.sendAsync(createLinkData(url, {
            pageId: this.id,
            sourceId: host.editor.id,
        }));
    }

    async openCategory(category: string): Promise<void> {
        const host = this.providerHost;
        const provider = host?.host.provider;
        if (!this.page || !host || !provider) throw new Error("Folder View action unavailable: no provider host is attached.");
        const segments = provider.getCategorySegments(this.categoryPath ?? provider.rootPath);
        const count = category ? category.split("/").length : 0;
        const targetCategory = count === 0
            ? provider.rootPath
            : segments[count - 1]?.category;
        if (targetCategory === undefined) throw new Error("Folder View action unavailable: invalid category breadcrumb.");
        const url = encodeCategoryLink({ type: provider.type, url: provider.sourceUrl, category: targetCategory });
        await app.events.openRawLink.sendAsync(createLinkData(url, {
            pageId: this.id,
            sourceId: host.editor.id,
        }));
    }

    async refresh(): Promise<void> {
        if (!this.page || !this.providerHost?.host.provider) {
            throw new Error("Folder View action unavailable: no provider host is attached.");
        }
        // No mounted view: nothing is stale, a view loads when it mounts.
        if (this.queue.hasRequestHandler) await this.queue.execute({ type: "reload" });
    }

    /** Decoded link metadata. Null if filePath is not a valid tree-category:// link. */
    get decodedLink(): ITreeProviderLink | null {
        const filePath = this.state.get().filePath;
        if (!filePath) return null;
        return decodeCategoryLink(filePath);
    }

    /** Initialize from an ITreeProviderLink (sets filePath and title). */
    initFromLink(link: ITreeProviderLink): void {
        const title = fpBasename(link.category) || link.category || "Folder";
        this.state.update((s) => {
            s.title = title;
            s.filePath = encodeCategoryLink(link);
        });
    }
}
