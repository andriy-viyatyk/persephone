import type { IThemes } from "../../../api/types/themes";
import type { IAiMember, IAiVisionDescriptor } from "ai-vision";

const THEME_MEMBERS: readonly IAiMember[] = [
    { name: "list", kind: "method", signature: "list()", summary: "Built-in and saved custom theme definitions (copies)." },
    { name: "get", kind: "method", signature: "get(id)", summary: "One theme definition by id (a copy)." },
    { name: "current", kind: "property", summary: "Current definition, including a temporary preview." },
    { name: "derive", kind: "method", signature: "derive(base, isDark?)", summary: "Derive a complete theme from a base palette." },
    { name: "contrast", kind: "method", signature: "contrast(themeOrFile)", summary: "Measure declared text/surface contrast pairs." },
    { name: "fork", kind: "method", signature: "fork(id)", summary: "An id-less draft that pins every color of a theme." },
    { name: "file", kind: "method", signature: "file(id)", summary: "A custom theme's stored file (base intent, isDark, overrides, id) for editing; null for built-ins." },
    { name: "save", kind: "method", signature: "save(draft)", summary: "Create or replace a custom theme file; does not select it or end a preview.", caution: "overwrites a theme file" },
    { name: "rename", kind: "method", signature: "rename(id, name)", summary: "Rename a custom theme; the id stays.", caution: "writes a theme file" },
    { name: "delete", kind: "method", signature: "delete(id)", summary: "Delete a custom theme file.", caution: "deletes the file; if selected, persists the fallback theme" },
    { name: "apply", kind: "method", signature: "apply(id)", summary: "Select a theme now and save it for every window.", caution: "persists a setting for all windows" },
    { name: "preview", kind: "method", signature: "preview(themeDraft)", summary: "Show a draft (for example from fork) in this window without saving anything." },
    { name: "endPreview", kind: "method", signature: "endPreview()", summary: "End the preview and restore the selected theme." },
];

export function describeThemes(instance: unknown): IAiVisionDescriptor {
    const themes = instance as IThemes;
    return {
        kind: "Themes",
        summary: "Built-in and custom themes: inspect, derive, preview, save, apply.",
        members: THEME_MEMBERS,
        help: "A preview lives in this window's memory: it survives theme and settings file reloads and lasts until endPreview(), apply() or a window reload. A board's preview ends when the board closes or reloads.",
        summarize: () => ({ kind: "Themes", count: themes.list().length, current: themes.current.id }),
    };
}
