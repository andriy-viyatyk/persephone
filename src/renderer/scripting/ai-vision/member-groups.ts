// The two rules of member groups: every row of a grouped table has a known group, and the list of groups
// is the one owner of the order in which the rows print.
import type { IAiMember, IAiMemberGroup } from "ai-vision";

/** Throws at module load for a row whose group is not in `groups`, as a row without a tier does. */
export function requireMemberGroups(owner: string, groups: readonly IAiMemberGroup[], rows: readonly IAiMember[]): void {
    const known = new Set(groups.map(group => group.key));
    for (const row of rows) {
        if (!row.group || !known.has(row.group)) throw new Error(`member-groups: ${owner} row "${row.name}" has no known group.`);
    }
}

/** Rows in the order of `groups` (stable); rows without a group (`id`, `name`, `app`, hidden aliases) come first. */
export function inGroupOrder(groups: readonly IAiMemberGroup[], rows: readonly IAiMember[]): IAiMember[] {
    const rank = new Map(groups.map((group, index) => [group.key, index]));
    const of = (row: IAiMember): number => rank.get(row.group ?? "") ?? -1;
    return [...rows].sort((a, b) => of(a) - of(b));
}
