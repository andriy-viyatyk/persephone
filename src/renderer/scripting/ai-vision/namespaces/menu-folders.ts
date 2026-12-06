import type { IMenuFolders } from "../../../api/types/menu-folders";
import type { IAiMember, IAiVisionDescriptor } from "ai-vision";

const MENU_FOLDERS_MEMBERS: readonly IAiMember[] = [
    { name: "folders", kind: "property", summary: "Configured sidebar folders." },
    { name: "add", kind: "method", signature: "add(folder: { name, path?, files? })", summary: "Add a folder; returns its generated id.", caution: "persists the change" },
    { name: "remove", kind: "method", signature: "remove(id)", summary: "Remove a folder.", caution: "persists the change" },
    { name: "find", kind: "method", signature: "find(id)", summary: "Find a folder by id." },
    { name: "move", kind: "method", signature: "move(sourceId, targetId)", summary: "Reorder folders.", caution: "persists the change" },
];

export function describeMenuFolders(instance: unknown): IAiVisionDescriptor {
    const menuFolders = instance as IMenuFolders;
    return {
        kind: "MenuFolders",
        summary: "Configured folders shown in the sidebar.",
        members: MENU_FOLDERS_MEMBERS,
        summarize: () => ({ kind: "MenuFolders", count: menuFolders.folders.length }),
    };
}
