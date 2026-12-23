import { TModel } from "../../core/state/model";
import { TGlobalState } from "../../core/state/state";
import type { IMenuFolders, IMenuFolder } from "../types/menu-folders";
import { api } from "../../../ipc/renderer/api";
import { t } from "../../../shared/i18n/t";
import { errMessage } from "../../../shared/utils";
import { fpBasename } from "../../core/utils/file-path";
import { WatchedDataFile, type DataChange, type DataParse } from "../watched-data-file";

const menuFoldersFileName = "menuFolders.json";

// Keep MenuFolder as the mutable internal type (matches persisted JSON shape)
export interface MenuFolder {
    id?: string;
    name: string;
    path?: string;
    files?: string[];
}

const defaultMenuFoldersState = {
    folders: [] as MenuFolder[],
};

type MenuFoldersState = typeof defaultMenuFoldersState;

function isFolderList(folders: unknown): folders is MenuFolder[] {
    if (!Array.isArray(folders)) return false;
    return folders.every((folder: unknown) => {
        if (!folder || typeof folder !== "object") return false;
        const f = folder as { name?: unknown; path?: unknown; files?: unknown };
        return typeof f.name === "string" &&
            (f.path === undefined || typeof f.path === "string") &&
            (f.files === undefined ||
                (Array.isArray(f.files) &&
                    f.files.every((file: unknown) => typeof file === "string")));
    });
}

/** Unknown fields, of the file and of a folder, are kept. A file without `folders` is an empty list. */
function parseMenuFolders(text: string): DataParse<MenuFoldersState> {
    let content: unknown;
    try {
        content = JSON.parse(text);
    } catch (error) {
        return { ok: false, problem: { error: errMessage(error) } };
    }
    if (content && typeof content === "object" && !Array.isArray(content)) {
        const folders = (content as { folders?: unknown }).folders ?? [];
        if (isFolderList(folders)) return { ok: true, value: { ...content, folders } };
    }
    return { ok: false, problem: { error: "The folder list is not valid." } };
}

class MenuFoldersModel extends TModel<MenuFoldersState> implements IMenuFolders {
    private readonly file = new WatchedDataFile<MenuFoldersState>({
        fileName: menuFoldersFileName,
        watchName: "menu folders",
        debounceMs: 200,
        defaultValue: () => defaultMenuFoldersState,
        parse: parseMenuFolders,
        serialize: (value) => JSON.stringify(value, null, 4),
        onValue: (value) => this.publish(value),
    });

    constructor() {
        super(new TGlobalState(defaultMenuFoldersState));
        void this.file.start();
    }

    private publish(value: MenuFoldersState): void {
        if (JSON.stringify(this.state.get().folders) === JSON.stringify(value.folders)) return;
        this.state.update((s) => {
            s.folders = value.folders;
        });
    }

    private change(change: DataChange<MenuFoldersState>): void {
        this.publish(this.file.change(change));
    }

    // ── IMenuFolders ────────────────────────────────────────────────

    get folders(): readonly IMenuFolder[] {
        return this.state.get().folders as IMenuFolder[];
    }

    add = (folder: { name: string; path?: string; files?: string[] }): string => {
        const id = crypto.randomUUID();
        const added: MenuFolder = { id, ...folder };
        this.change((value) => value.folders.some((existing) => existing.id === id)
            ? value
            : { ...value, folders: [...value.folders, added] });
        return id;
    };

    addWithDialog = async (): Promise<void> => {
        const result = await api.showOpenFolderDialog({ title: t("shell.selectFolderToAdd") });
        if (result && result.length > 0) {
            const folderPath = result[0];
            this.add({ name: fpBasename(folderPath), path: folderPath });
        }
    };

    remove = (id: string) => {
        this.change((value) => ({ ...value, folders: value.folders.filter((folder) => folder.id !== id) }));
    };

    find = (id: string): IMenuFolder | undefined => {
        return this.state.get().folders.find((folder) => folder.id === id) as IMenuFolder | undefined;
    };

    move = (sourceId: string, targetId: string) => {
        this.change((value) => {
            const sourceIndex = value.folders.findIndex((folder) => folder.id === sourceId);
            const targetIndex = value.folders.findIndex((folder) => folder.id === targetId);
            if (sourceIndex === -1 || targetIndex === -1) return value;
            const folders = [...value.folders];
            const [movedFolder] = folders.splice(sourceIndex, 1);
            folders.splice(targetIndex, 0, movedFolder);
            return { ...value, folders };
        });
    };
}

export const menuFolders = new MenuFoldersModel();
