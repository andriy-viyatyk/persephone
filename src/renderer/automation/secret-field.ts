/** DOM hints that a control holds a secret; nothing in the accessibility tree says it. */
export function looksLikeSecretField(hints: { autocomplete?: string | null; name?: string | null; id?: string | null }): boolean {
    const lower = (text?: string | null) => (text ?? "").toLowerCase();
    return /current-password|new-password/.test(lower(hints.autocomplete))
        || /passw|pwd/.test(`${lower(hints.name)} ${lower(hints.id)}`);
}
