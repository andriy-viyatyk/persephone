import type { DialogRaiser } from "../../api/dialogs/agent-visibility";
import { TDialogModel } from "../../core/state/model";
import { TComponentState } from "../../core/state/state";
import { showDialog } from "../../api/dialogs/dialogs-state";
import { registerDialogView } from "../../api/dialogs/dialog-view-registry";
import type { LinkItem } from "./linkTypes";
import type { ImageRoute } from "./routed-src";
import { EditLinkDialogView } from "./EditLinkDialogView";
import { t } from "../../../shared/i18n/t";
import { normalizeCategory } from "./link-collection";

// =============================================================================
// Types
// =============================================================================

interface EditLinkDialogState {
    dialogTitle: string;
    linkTitle: string;
    href: string;
    category: string;
    tags: string[];
    imgSrc: string;
    target: string;
    categories: string[];
    availableTags: string[];
    discoveredImages: string[];
    /** — route (Tor or proxied profile) to fetch preview/discovered images through. */
    imageProxy: ImageRoute | null;
}

export type EditLinkResult = Omit<LinkItem, "id"> | undefined;

// =============================================================================
// Model
// =============================================================================

export const editLinkDialogId = Symbol("editLinkDialog");

export class EditLinkDialogModel extends TDialogModel<EditLinkDialogState, EditLinkResult> {
    handleKeyDown = (e: KeyboardEvent) => {
        if (e.defaultPrevented) return;
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            this.save();
        }
    };

    setTitle = (value: string) => {
        this.state.update((s) => { s.linkTitle = value; });
    };

    setHref = (value: string) => {
        this.state.update((s) => { s.href = value; });
    };

    setCategory = (value: string) => {
        this.state.update((s) => { s.category = value; });
    };

    setCategoryFromBlur = (finalValue?: string) => {
        if (finalValue !== undefined) {
            this.state.update((s) => { s.category = finalValue; });
        }
    };

    setImgSrc = (value: string) => {
        this.state.update((s) => { s.imgSrc = value; });
    };

    setTarget = (value: string) => {
        this.state.update((s) => { s.target = value; });
    };

    setTags = (tags: string[]) => {
        this.state.update((s) => { s.tags = tags; });
    };

    selectDiscoveredImage = (url: string) => {
        this.state.update((s) => { s.imgSrc = url; });
    };

    save = () => {
        const state = this.state.get();
        this.close({
            title: state.linkTitle.trim(),
            href: state.href.trim(),
            category: normalizeCategory(state.category),
            tags: state.tags,
            isDirectory: false,
            imgSrc: state.imgSrc.trim() || undefined,
            target: state.target || undefined,
        });
    };
}

registerDialogView(editLinkDialogId, EditLinkDialogView);

// =============================================================================
// Public API
// =============================================================================

export interface ShowEditLinkDialogOptions {
    /** Dialog title (default: "Edit Link" or "Add Link") */
    title?: string;
    /** Existing link data (for editing) or defaults (for creating) */
    link?: Partial<LinkItem>;
    /** Available categories for autocomplete */
    categories?: string[];
    /** Available tags for autocomplete */
    tags?: string[];
    /** Discovered images from browser (for future integration) */
    discoveredImages?: string[];
    /** — route to fetch preview/discovered images through. Pass the
     *  owning LinkEditor's `imageProxy`; omit on direct pages. */
    imageProxy?: ImageRoute | null;
    /** The page the link comes from, so agents do not read a private one. */
    raiser?: DialogRaiser;
}

export function showEditLinkDialog(options: ShowEditLinkDialogOptions = {}): Promise<EditLinkResult> {
    const { link = {}, categories = [], tags = [], discoveredImages = [] } = options;

    const modelState: EditLinkDialogState = {
        dialogTitle: options.title || (link.id ? t("links.editLink") : t("links.addLink")),
        linkTitle: link.title ?? "",
        href: link.href ?? "",
        category: link.category ?? "",
        tags: link.tags ? [...link.tags] : [],
        imgSrc: link.imgSrc ?? "",
        target: link.target ?? "",
        categories,
        availableTags: tags,
        discoveredImages,
        imageProxy: options.imageProxy ?? null,
    };

    const model = new EditLinkDialogModel(new TComponentState(modelState));
    return showDialog({
        viewId: editLinkDialogId,
        model,
        raiser: options.raiser,
    });
}
