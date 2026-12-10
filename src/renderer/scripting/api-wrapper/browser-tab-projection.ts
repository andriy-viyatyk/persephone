import type { ITargetTab } from "../../automation/types";
import type { IBrowserTab } from "../../api/types/browser-editor";

/** Project an internal target tab into the script-facing tab (`url` / `title` omitted when empty). */
export function toBrowserTab(tab: ITargetTab): IBrowserTab {
    return {
        id: tab.id,
        ...(tab.url ? { url: tab.url } : {}),
        ...(tab.title ? { title: tab.title } : {}),
        loading: tab.loading,
        active: tab.active,
    };
}
