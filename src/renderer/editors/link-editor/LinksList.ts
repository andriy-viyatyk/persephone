import type { ILink } from "../../api/types/io.tree";
import type { LinkCollectionViewProps } from "./LinksItemsView";

export interface LinksListProps extends LinkCollectionViewProps {
    searchText?: string;
    /** The keyboard has gone from one row to another; with Shift it extends the selection. Not called for a click. */
    onMarkedChange?: (link: ILink, before: ILink | undefined, extendsSelection: boolean) => void;
    allTags?: string[];
    onToggleTag?: (link: ILink, tag: string) => void;
}
