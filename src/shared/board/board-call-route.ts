const THEME_METHOD_NAMES = [
    "list", "get", "current", "derive", "contrast", "fork", "file", "save", "rename", "delete", "apply", "preview", "endPreview",
] as const;
export type BoardThemeMethod = (typeof THEME_METHOD_NAMES)[number];

export function isBoardThemeMethod(method: string): method is BoardThemeMethod {
    return (THEME_METHOD_NAMES as readonly string[]).includes(method);
}

export function boardThemeMethodOf(path: string): string | undefined {
    return /^themes\.([a-zA-Z]+)$/.exec(path)?.[1];
}
