export const ANNOTATION_COLORS = {
    black: "#111111",
    white: "#ffffff",
    red: "#e53935",
    orange: "#fb8c00",
    yellow: "#fdd835",
    green: "#43a047",
    blue: "#1e88e5",
    purple: "#8e24aa",
} as const;

// These colors are image content. Keeping them fixed makes exported marks identical in every theme.
export type AnnotationColorName = keyof typeof ANNOTATION_COLORS;
export type AnnotationTool = "pencil" | "line" | "arrow" | "rectangle" | "highlighter";
export const ANNOTATION_WIDTHS = [2, 4, 8] as const;
export type AnnotationWidth = typeof ANNOTATION_WIDTHS[number];
export const DEFAULT_ANNOTATION_COLOR: AnnotationColorName = "red";
export const DEFAULT_ANNOTATION_TOOL: AnnotationTool = "pencil";
export const DEFAULT_ANNOTATION_WIDTH: AnnotationWidth = 4;
/** The highlighter is a broad translucent marker: its stroke is this many times the selected width. */
export const HIGHLIGHTER_WIDTH_FACTOR = 4;
/** Highlighter marks are translucent so the content under them stays readable. */
export const HIGHLIGHTER_OPACITY = 0.5;

/** Stroke width in image pixels that a mark drawn with `tool` at the selected `width` gets. */
export function markStrokeWidth(tool: AnnotationTool, width: AnnotationWidth): number {
    return tool === "highlighter" ? width * HIGHLIGHTER_WIDTH_FACTOR : width;
}

/** Opacity of a mark drawn with `tool`; the on-screen SVG and the PNG export both use it. */
export function markOpacity(tool: AnnotationTool): number {
    return tool === "highlighter" ? HIGHLIGHTER_OPACITY : 1;
}
