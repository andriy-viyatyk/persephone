import type { IFileLink, ILink, ITreeProvider } from "../../api/types/io.tree";
import { FILE_LINK, LINK, resolveTraits, type TraitDragPayload } from "../../core/traits";
import { normalizeHref } from "./href-utils";
import { boardSchemeOwner, schemeOf } from "../../content/scheme-registry";
import { treeActionPolicy, treeTransferCapability } from "../../content/tree-providers/tree-provider-capabilities";
import { resolveTreeDragSource } from "./tree-drag-source";
import { ui } from "../../api/ui";
import { t } from "../../../shared/i18n/t";
import type { TreeDropMode } from "./tree-drop-mode";
import {
    copyLocalItemsInto,
    dropOsFilesInto,
    importFilesInto,
    importLinksInto,
    moveItemsInto,
    moveTreeItemsInto,
    transferTreeFiles,
    transferTreeItems,
    type DropTarget,
} from "./tree-drop-actions";

export type TraitDropAction =
    | { kind: "move"; items: ILink[] }
    | { kind: "copy-local"; items: ILink[] }
    | { kind: "move-tree"; provider: ITreeProvider; items: ILink[]; sourcePaths: string[] }
    | { kind: "import-links"; items: ILink[] }
    | { kind: "import-files"; files: IFileLink[] }
    | { kind: "transfer-files"; files: IFileLink[] }
    | { kind: "transfer-source-unavailable" }
    | { kind: "transfer"; sourceProvider: ITreeProvider; items: ILink[] }
    | null;

export interface TraitDropRequest {
    /** Self/descendant guard: the hovered row href, or the open category. */
    targetHref: string;
    /** Provider list path of the drop folder. */
    targetListPath: string;
    allowLinkImport: boolean;
}

export interface TraitDropResolution {
    /** The one "same source" rule: link trait source id equals `provider.sourceUrl`. */
    sameSource: boolean;
    /** Action when the drop mode is "move". */
    move: TraitDropAction;
    /** Action when the drop mode is "copy". */
    copy: TraitDropAction;
}

/** Where a resolved drop lands: the two target flavours plus the self/descendant guard href. */
export interface TreeDropTarget {
    /** List path and title for the confirm dialogs (move, copy, transfer, local import). */
    target: DropTarget;
    /** Category-href flavour for importFiles / importLinks on catalog providers. */
    importCategory: string;
    /** Href checked by the same-source self/descendant guards. */
    guardHref: string;
}

export interface TreeDropExecution {
    provider: ITreeProvider;
    target: TreeDropTarget;
    mode: TreeDropMode;
}

/** Runs one resolved drop action. The host re-lists afterwards (the controller owns that rule). */
export async function executeTraitDropAction(
    action: NonNullable<TraitDropAction>,
    run: TreeDropExecution,
): Promise<void> {
    const { provider, target: { target, importCategory }, mode } = run;
    switch (action.kind) {
        case "move":
            await moveItemsInto(provider, action.items, target);
            return;
        case "copy-local":
            await copyLocalItemsInto(provider, action.items, target);
            return;
        case "move-tree":
            await moveTreeItemsInto(action.provider, action.items, action.sourcePaths, target);
            return;
        case "transfer":
            await transferTreeItems(action.sourceProvider, provider, action.items, target, mode);
            return;
        case "transfer-files":
            await transferTreeFiles(action.files, provider, target, mode);
            return;
        case "transfer-source-unavailable":
            ui.notify(t("dialogs.treeTransferLiveSourceUnavailable"), "warning");
            return;
        case "import-links":
            await importLinksInto(provider, action.items, importCategory);
            return;
        case "import-files":
            if (treeActionPolicy(provider).localFilesystem) await dropOsFilesInto(provider, action.files, target);
            else await importFilesInto(provider, action.files, importCategory);
            return;
        default: {
            const unreachable: never = action;
            return unreachable;
        }
    }
}

/** Resolves an accepted trait payload into the provider-level action for both drop modes from
 * one preamble. Callers retain target conversion and refresh. */
export function resolveTraitDrop(
    provider: ITreeProvider,
    payload: TraitDragPayload,
    request: TraitDropRequest,
): TraitDropResolution {
    const { targetHref, allowLinkImport } = request;
    const traits = resolveTraits(payload.typeId);
    const linkTrait = traits?.get(LINK);
    const items = linkTrait?.getItems(payload.data) ?? [];
    const sameSource = !!linkTrait
        && linkTrait.getSourceId?.(payload.data) === provider.sourceUrl;
    const sourceProvider = resolveTreeDragSource(linkTrait?.getTreeDragToken?.(payload.data));
    const sourceTransfer = sourceProvider && treeTransferCapability(sourceProvider);
    const targetTransfer = treeTransferCapability(provider);
    const policy = treeActionPolicy(provider);

    const actionFor = (forceCopy: boolean): TraitDropAction => {
        if (sameSource && forceCopy && policy.localFilesystem) {
            return sourceProvider && sourceTransfer && targetTransfer ? { kind: "copy-local", items } : null;
        }

        if (items.length && targetTransfer && provider.writable && !sourceProvider
            && items.some((item) => !!boardSchemeOwner(schemeOf(item.href) ?? ""))) {
            return { kind: "transfer-source-unavailable" };
        }

        if (items.length && targetTransfer && provider.writable && sourceProvider && sourceTransfer
            && (!sameSource || forceCopy)) {
            return { kind: "transfer", sourceProvider, items };
        }

        if (sameSource && items.length) {
            if (forceCopy) return null;
            if (targetTransfer && sourceTransfer && sourceTransfer.backingStoreKey === targetTransfer.backingStoreKey
                && !policy.localFilesystem && !forceCopy) {
                try {
                    const targetPath = request.targetListPath;
                    const sourcePaths = items.map((item) => sourceTransfer.pathForLink(item));
                    if (sourcePaths.some((path) => path === targetPath || targetTransfer.isInside(path, targetPath) !== false)) return null;
                    return { kind: "move-tree", provider, items, sourcePaths };
                } catch {
                    return null;
                }
            }
            if (items.some(item => {
                const scheme = schemeOf(item.href);
                return !!scheme && !!boardSchemeOwner(scheme);
            })) return null;
            const target = normalizeHref(targetHref);
            if (items.some((item) => normalizeHref(item.href) === target)) return null;
            const sourceDirectories = items
                .filter((item) => item.isDirectory)
                .map((item) => normalizeHref(item.href) + "/");
            if (sourceDirectories.some((directory) => target.startsWith(directory))) return null;
            return { kind: "move", items };
        }

        if (allowLinkImport && provider.importLinks && linkTrait && items.length) {
            return { kind: "import-links", items };
        }

        const fileLink = traits?.get(FILE_LINK);
        const files = fileLink?.getFiles(payload.data) ?? [];
        if (provider.writable && targetTransfer && !policy.localFilesystem && files.length) {
            return { kind: "transfer-files", files };
        }
        if (provider.importFiles && files.length) {
            return { kind: "import-files", files };
        }
        return null;
    };

    return { sameSource, move: actionFor(false), copy: actionFor(true) };
}
