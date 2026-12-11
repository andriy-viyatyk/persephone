/**
 * The origin a host-drawn surface (dialog title, popup title, notice, prompt) names for page content.
 * The frame's own origin wins when it is set and not the opaque "null"; otherwise `scheme://host` for web
 * pages and the bare scheme (`about:`, `data:`) for everything else. "" when neither parses.
 */
export function originLabel(url: string, frameOrigin?: string): string {
    if (frameOrigin && frameOrigin !== "null") return frameOrigin;
    if (!URL.canParse(url)) return "";
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") return `${parsed.protocol}//${parsed.host}`;
    return parsed.protocol;
}
