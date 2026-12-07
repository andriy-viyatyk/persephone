export interface BoardEditorPriorityEntry {
    priority: number;
    local: boolean;
    sourceKey?: string;
}

/** Compare editor claims by manifest priority, ownership and catalog order. A zero result
 * preserves the caller's prior enumeration order through stable Array#sort. */
export function compareBoardEditorPriority<T extends BoardEditorPriorityEntry>(
    left: T,
    right: T,
    sourceOrder: readonly string[],
): number {
    if (left.priority !== right.priority) return right.priority - left.priority;
    if (left.local !== right.local) return left.local ? -1 : 1;
    const leftIndex = left.sourceKey ? sourceOrder.indexOf(left.sourceKey) : -1;
    const rightIndex = right.sourceKey ? sourceOrder.indexOf(right.sourceKey) : -1;
    if (leftIndex >= 0 && rightIndex >= 0) {
        return leftIndex - rightIndex;
    }
    return 0;
}
