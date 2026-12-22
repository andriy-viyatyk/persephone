import type { ILink } from "../../api/types/io.tree";

/**
 * True for the ".." navigation row that `FileTreeProvider.list` returns below its root. The row can be
 * opened and dropped on. It is never selected, deleted, renamed, copied or dragged, and never a child.
 */
export function isParentRow(item: Pick<ILink, "title" | "isDirectory">): boolean {
    return item.isDirectory && item.title === "..";
}
