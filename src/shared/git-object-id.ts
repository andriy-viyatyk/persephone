const GIT_OBJECT_ID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;

/** A full Git object id: 40 hex characters (SHA-1) or 64 (SHA-256). Abbreviated or odd-length ids are not ids. */
export function isGitObjectId(value: unknown): boolean {
    return typeof value === "string" && GIT_OBJECT_ID.test(value);
}
