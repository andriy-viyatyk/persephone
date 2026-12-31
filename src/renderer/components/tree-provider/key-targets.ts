/**
 * The rows that a key is for, in the Explorer and in a folder page: the selected ones, or only the marked row (`keyItem` of the list) when
 * the arrow keys have gone to one that isn't among them.
 */
export function keyTargets<Row>(selected: Row[], marked: Row | undefined): Row[] {
    return marked === undefined || selected.includes(marked) ? selected : [marked];
}
