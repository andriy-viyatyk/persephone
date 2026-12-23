const MAX_LIST_PAGES = 100;

/** Reads every page of an MCP list. Stops when the server repeats a cursor. */
export async function readAllPages<Key extends string, Page extends Record<Key, unknown[]> & { nextCursor?: string }>(
    key: Key,
    read: (params?: { cursor: string }) => Promise<Page>,
): Promise<Pick<Page, Key>> {
    const items: unknown[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
        const page: Page = await read(cursor === undefined ? undefined : { cursor });
        items.push(...page[key]);
        if (cursor !== undefined) seen.add(cursor);
        cursor = page.nextCursor;
    } while (cursor !== undefined && !seen.has(cursor) && seen.size < MAX_LIST_PAGES);
    return { [key]: items } as Pick<Page, Key>;
}
