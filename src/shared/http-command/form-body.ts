export interface FormField { key: string; value: string }

/** The bytes that the board sends for a form table. */
export const encodeFormFields = (fields: FormField[]): string =>
    fields.map((f) => `${encodeURIComponent(f.key)}=${encodeURIComponent(f.value)}`).join("&");

const ENCODED = /^(?:[A-Za-z0-9\-._~!'()*+]|%[\dA-Fa-f]{2})*$/;

/** The table of a form body, or null when a table would not send the same data: the text then stays raw. `+` is a space. */
export function decodeFormFields(text: string): FormField[] | null {
    const fields: FormField[] = [];
    for (const pair of text.split("&")) {
        const eq = pair.indexOf("=");
        const [key, value] = [pair.slice(0, eq), pair.slice(eq + 1)];
        if (eq < 1 || !ENCODED.test(key) || !ENCODED.test(value)) return null;
        try {
            const decode = (s: string) => decodeURIComponent(s.replace(/\+/g, "%20"));
            fields.push({ key: decode(key), value: decode(value) });
        } catch {
            return null;
        }
    }
    return fields.every((f) => f.key === f.key.trim() && f.key) ? fields : null;
}
