/**
 * Accepts only a plain `http://127.0.0.1:<port>` URL without credentials, query or hash, and
 * returns it without trailing slashes. Test-only remote sources use nothing else.
 */
export function parseTestLoopbackUrl(value: string | undefined): string | undefined {
    const match = value ? /^http:\/\/127\.0\.0\.1:(\d{1,5})(\/[^?#]*)?$/.exec(value) : null;
    if (!value || !match) return undefined;

    const port = Number(match[1]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined;

    try {
        const parsed = new URL(value);
        if (
            parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1" ||
            parsed.username || parsed.password ||
            parsed.search || parsed.hash
        ) {
            return undefined;
        }
        return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
    } catch {
        return undefined;
    }
}
