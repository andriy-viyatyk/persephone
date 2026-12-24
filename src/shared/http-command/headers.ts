import type { HttpHeader } from "./types";

export function findHeader(headers: HttpHeader[], name: string): HttpHeader | undefined {
    const wanted = name.toLowerCase();
    return headers.find((header) => header.name.toLowerCase() === wanted);
}

/** One value per name, for a sender that takes a record: repeats are joined, as curl's server sees them. */
export function headerRecord(headers: HttpHeader[]): Record<string, string> {
    const byName = new Map<string, HttpHeader>();
    for (const { name, value } of headers) {
        const key = name.toLowerCase();
        const first = byName.get(key);
        if (!first) byName.set(key, { name, value });
        else first.value += `${key === "cookie" ? "; " : ", "}${value}`;
    }
    return Object.fromEntries(Array.from(byName.values(), ({ name, value }) => [name, value]));
}
