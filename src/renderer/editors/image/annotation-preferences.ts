import { settings } from "../../api/settings/settings";
import {
    ANNOTATION_COLORS, ANNOTATION_WIDTHS, DEFAULT_ANNOTATION_COLOR, DEFAULT_ANNOTATION_TOOL, DEFAULT_ANNOTATION_WIDTH,
    type AnnotationColorName, type AnnotationTool, type AnnotationWidth,
} from "./annotation-palette";

/** The panel choices a new image starts with: the last ones picked in any image. */
export interface AnnotationPreferences {
    tool: AnnotationTool;
    color: AnnotationColorName;
    width: AnnotationWidth;
}

const SETTING = "image-annotation.tools";
const TOOLS: readonly AnnotationTool[] = ["pencil", "line", "arrow", "rectangle", "highlighter"];

/** The remembered choices; each unknown or hand-edited value falls back to its default. */
export function readAnnotationPreferences(): AnnotationPreferences {
    const stored = settings.get(SETTING) as Partial<Record<keyof AnnotationPreferences, unknown>> | undefined;
    const tool = TOOLS.find((item) => item === stored?.tool) ?? DEFAULT_ANNOTATION_TOOL;
    const color = typeof stored?.color === "string" && Object.prototype.hasOwnProperty.call(ANNOTATION_COLORS, stored.color)
        ? stored.color as AnnotationColorName
        : DEFAULT_ANNOTATION_COLOR;
    const width = ANNOTATION_WIDTHS.find((item) => item === stored?.width) ?? DEFAULT_ANNOTATION_WIDTH;
    return { tool, color, width };
}

/** Remember the current choices for the next image; skips the write when nothing changed. */
export function rememberAnnotationPreferences(preferences: AnnotationPreferences): void {
    const current = readAnnotationPreferences();
    if (current.tool === preferences.tool && current.color === preferences.color && current.width === preferences.width) return;
    settings.set(SETTING, { ...preferences });
}
