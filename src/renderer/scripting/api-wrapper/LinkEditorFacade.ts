import { EditorFacadeBase } from "./EditorFacadeBase";
import type { ILinkEditor } from "../../api/types/link-editor";
import type { LinkEditor } from "../../editors/link-editor";
import type { LinkItem } from "../../editors/link-editor/linkTypes";
import type { IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";

const LINK_EDITOR_MEMBERS: readonly IAiMember[] = [
    { name: "links", kind: "property", summary: "All links, unfiltered by the UI, as copies { id, url, title, category, tags, pinned, isDirectory }." },
    { name: "categories", kind: "property", summary: "All category names." },
    { name: "tags", kind: "property", summary: "All tag names." },
    { name: "linksCount", kind: "property", summary: "Total links." },
    { name: "addLink", kind: "method", signature: "addLink(url, title?, category?)", summary: "Add a link. An omitted title or category takes the current filter; pass \"\" for none." },
    { name: "deleteLink", kind: "method", signature: "deleteLink(id)", summary: "Delete a link at once, without a confirmation.", caution: "deletes the link" },
    { name: "updateLink", kind: "method", signature: "updateLink(id, data: { title?, category?, url? })", summary: "Update a link's title, category or url." },
];

const LINK_EDITOR_HELP = "";

/**
 * Safe facade around LinkEditor for script access.
 * Implements the ILinkEditor interface from api/types/link-editor.d.ts.
 *
 * - Links are read-only snapshots (ILink projection of LinkItem)
 * - `href` is exposed as `url`, `pinned` is computed from state
 * - Delete operations skip confirmation dialogs
 */
export class LinkEditorFacade extends EditorFacadeBase<LinkEditor> implements IAiVisible, ILinkEditor {
    constructor(private readonly editor: LinkEditor, readonly id: "link-view", readonly name: string) { super(id, name); this.setEditor(editor); }

    get aiVision(): IAiVisionDescriptor {
        return this.describeEditor({
            kind: "LinkEditor", summary: "Links collection: links, categories and tags.",
            members: LINK_EDITOR_MEMBERS,
            identitySummaries: { id: "Current editor id.", name: "Editor display name." },
            help: LINK_EDITOR_HELP,
            summarize: () => ({
                kind: "LinkEditor", id: this.id, name: this.name,
                linksCount: this.linksCount,
                categories: this.categories,
                tags: this.tags,
            }),
        });
    }

    get links(): Array<{ readonly id: string; readonly url: string; readonly title: string; readonly category: string; readonly tags: readonly string[]; readonly pinned: boolean; readonly isDirectory: boolean }> {
        return this.editor.state.get().data.links.map((link) => mapLink(link, this.editor));
    }

    get categories(): string[] {
        return this.editor.state.get().categories;
    }

    get tags(): string[] {
        return this.editor.state.get().tags;
    }

    get linksCount(): number {
        return this.editor.state.get().data.links.length;
    }

    addLink(url: string, title?: string, category?: string): void {
        this.editor.addLink({ href: url, title, category });
    }

    deleteLink(id: string): void {
        this.editor.deleteLink(id, true);
    }

    updateLink(id: string, data: { title?: string; category?: string; url?: string }): void {
        const updates: Partial<Omit<LinkItem, "id">> = {};
        if (data.title !== undefined) updates.title = data.title;
        if (data.category !== undefined) updates.category = data.category;
        if (data.url !== undefined) updates.href = data.url;
        this.editor.updateLink(id, updates);
    }
}

/** Map internal LinkItem → ILink. */
function mapLink(link: LinkItem, editor: LinkEditor) {
    return {
        id: link.id,
        url: link.href,
        title: link.title,
        category: link.category,
        tags: link.tags ?? [],
        pinned: editor.isLinkPinned(link.id),
        isDirectory: link.isDirectory ?? false,
    };
}
