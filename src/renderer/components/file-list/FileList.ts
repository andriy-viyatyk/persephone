import type { MenuItem } from "../../core/events/context-menu";

export interface FileListItem {
    filePath: string;
    title: string;
    isFolder?: boolean;
}

export interface FileListProps {
    items: FileListItem[];
    onClick: (item: FileListItem) => void;
    getContextMenu?: (item: FileListItem) => MenuItem[] | undefined;
    /** What stands at the right end of a row, made when the row is drawn. */
    getTrailing?: (item: FileListItem) => Element | undefined;
    /** Smaller text. */
    small?: boolean;
    selectedPath?: string;
}
