import type { TooltipContent } from "@persephone-ui/core";
import type { SlotContent } from "./fill-slot";

/** Content of a slot for `setTooltip` of the kit; nothing when it is empty. */
export function slotTooltip(content: SlotContent): TooltipContent {
    if (content instanceof Node) return content;
    if (typeof content === "string" || typeof content === "number") return String(content) || undefined;
    return undefined;
}
