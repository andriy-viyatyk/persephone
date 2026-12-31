/**
 * The row of a list of the kit that is outlined because the keyboard is at it. After a click there is none: the list then shows only what is
 * selected, and a row that was just taken out of the selection with Ctrl must not be what the next key is for.
 */
export function markedRow<Row>(list: HTMLElement, shown: readonly Row[], active: number): Row | undefined {
    return list.hasAttribute("data-keys") ? shown[active] : undefined;
}

/**
 * The rows that a key is for, in the Explorer and in a folder page: the selected ones, or only the marked row when the
 * arrow keys have gone to one that isn't among them.
 */
export function keyTargets<Row>(selected: Row[], marked: Row | undefined): Row[] {
    return marked === undefined || selected.includes(marked) ? selected : [marked];
}
