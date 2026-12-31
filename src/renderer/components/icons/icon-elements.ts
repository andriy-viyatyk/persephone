import type { ITreeProviderItem } from "../../api/types/io.tree";
import { createBoardGlyphElement } from "./board-glyph-element";
import { pointsToFolder } from "../../core/traits/linkTraits";
import { GitIcon, MemoryIcon, type SvgIconComponent, type SvgIconProps } from "../../theme/icons";
import { DefaultIcon } from "../../theme/language-icons";
import { MEMORY_ICON_COLOR } from "../../theme/palette-colors";
import { fpBasename, fpExtname, isPlainLocalPath } from "../../core/utils/file-path";
import { getHostname, getFaviconPathSync } from "./favicon-cache";
import {
    prepareFileIcon,
    resolveFileIcon,
    subscribeFileIconChanges,
    type FileTypeIconProps,
} from "./language-icon-resolver";
import { createIconElement } from "../../view/slots";
import { t } from "../../../shared/i18n/t";
import "./icon-elements.css";

/** The result of resolving an editor icon into a native element. */
export type EditorIconElement =
    | { kind: "element"; element: Element }
    | null;

function createSvg(icon: SvgIconComponent, props: SvgIconProps = {}): SVGElement {
    return icon.createElement(props);
}

function createImage(src: string, width: number | string, height: number | string): HTMLImageElement {
    const image = document.createElement("img");
    image.src = src;
    image.style.width = typeof width === "number" ? `${width}px` : width;
    image.style.height = typeof height === "number" ? `${height}px` : height;
    return image;
}

/** Create the actual SVG/IMG element for the existing file-icon precedence chain. */
export function createFileTypeIconElement(
    props: FileTypeIconProps = {},
): Element {
    const { language, fileName, width, height, ...svgProps } = props;
    const resolved = resolveFileIcon(fileName ?? "", language);

    if (resolved.kind === "board") {
        const size = typeof width === "number" ? width : 16;
        return createBoardGlyphElement(resolved.boardRoot, size);
    }

    if (resolved.kind === "component") {
        return createSvg(resolved.Icon, { ...svgProps, width, height });
    }

    if (resolved.kind === "system") {
        return createImage(resolved.url, width ?? 14, height ?? 14);
    }

    // The OS icon cache is keyed by extension, so ask for the type's icon by name only: a full
    // path would let the first file seen (an .exe's own icon) stand in for every file of its type.
    const ext = fpExtname(fileName ?? "").toLowerCase();
    if (ext) prepareFileIcon(fpBasename(fileName ?? ""));
    return createSvg(DefaultIcon, { ...svgProps, width, height });
}

/** Create a file icon from a path so folder-scoped board icons can be resolved. */
export function createFileIconElement(options: {
    path: string;
    width?: number;
    height?: number;
}): Element {
    return createFileTypeIconElement({
        fileName: options.path,
        width: options.width,
        height: options.height,
    });
}

/** Create the folder emoji element without adding another wrapper around it. */
export function createFolderIconElement(): HTMLSpanElement {
    const element = document.createElement("span");
    element.className = "folder-icon";
    element.style.fontSize = "13px";
    element.textContent = "\u{1F4C1}";
    element.setAttribute("aria-hidden", "true"); // an emoji is read out as a word
    return element;
}

/** The 16px row icon of a flat file list (`FileListView`, `FileGridView`): folder emoji or file-type icon. */
export function createFileRowIconElement(item: { filePath: string; isFolder?: boolean }): Element {
    return item.isFolder
        ? createFolderIconElement()
        : createFileIconElement({ path: item.filePath, width: 16, height: 16 });
}

function createFaviconOrFallback(href: string): Element {
    const hostname = getHostname(href);
    const path = getFaviconPathSync(hostname);
    return path
        ? createImage(path, 16, 16)
        : createFileTypeIconElement({ fileName: "page.html", width: 16, height: 16 });
}

function getHttpPathExtension(href: string): string | undefined {
    if (!href.startsWith("http://") && !href.startsWith("https://")) return undefined;
    try {
        return fpExtname(new URL(href).pathname).toLowerCase();
    } catch {
        return undefined;
    }
}

/** The icon of a tree or list row. A link gets a mark on top of the icon of what it is. */
export function createTreeProviderItemIconElement(item: ITreeProviderItem): Element {
    const icon = createItemIcon(item);
    if (!item.isLink) return icon;
    const marked = document.createElement("span");
    marked.setAttribute("data-link-mark", "");
    marked.append(icon, createIconElement("open-link", { width: 9, height: 9 }));
    return marked;
}

/** The place of an item as a tooltip says it: a link is named as one. */
export function itemLocationText(item: ITreeProviderItem): string {
    return item.isLink ? t("menus.linkTooltip", { path: item.href }) : item.href;
}

/** Create the direct-DOM equivalent of TreeProviderItemIcon's complete branch order. */
function createItemIcon(item: ITreeProviderItem): Element {
    if (item.icon === "git") return createSvg(GitIcon, { width: 16, height: 16 });
    if (item.icon === "mneme") {
        return createSvg(MemoryIcon, { width: 16, height: 16, color: MEMORY_ICON_COLOR });
    }
    if (item.icon === "board") return createBoardGlyphElement(item.boardIconRoot, 16);
    if (pointsToFolder(item)) return createFolderIconElement();

    const httpExt = getHttpPathExtension(item.href);
    if (httpExt !== undefined) {
        return httpExt
            ? createFileTypeIconElement({ fileName: item.title, width: 16, height: 16 })
            : createFaviconOrFallback(item.href);
    }

    const fileName = isPlainLocalPath(item.href) ? item.href : item.title;
    return createFileTypeIconElement({ fileName, width: 16, height: 16 });
}

/** Resolve an editor icon into a native element. */
export function createEditorIconElement(source: {
    noLanguage?: boolean;
    getIconElement?: () => Element | undefined;
    language?: string;
    title?: string;
}): EditorIconElement {
    const iconElement = source.getIconElement?.();
    if (iconElement) return { kind: "element", element: iconElement };

    if (!source.noLanguage) {
        return {
            kind: "element",
            element: createFileTypeIconElement({ language: source.language ?? "", fileName: source.title }),
        };
    }

    return null;
}

/**
 * Subscribe a native owner to file-icon resolution changes. The owner must dispose this handle
 * when the icon is replaced or removed. Favicon readiness remains separately keyed by hostname
 * through `onFaviconReady` in favicon-cache.ts.
 */
export function subscribeFileIconElements(listener: () => void): () => void {
    return subscribeFileIconChanges(listener);
}
