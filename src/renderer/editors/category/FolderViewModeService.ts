import type { CategoryViewMode } from "../../components/tree-provider/CategoryViewModel";
import { reportSaveFailed } from "../../api/data-file-report";
import { WatchedDataFile, type DataChange, type DataParse } from "../../api/watched-data-file";
import { underWindowLock } from "../../core/utils/window-lock";
import { pathsAreCaseInsensitive, toForwardSlashPath } from "../../../shared/platform";
import { errMessage } from "../../../shared/utils";

const FILE_NAME = "folderViewMode.json";

/** Normalized folder path to the mode chosen for it. */
type ViewModes = Record<string, CategoryViewMode>;

/** A record, so that a new mode of `CategoryViewMode` is a type error here. */
const VIEW_MODES = {
    "list": true,
    "tiles-landscape": true,
    "tiles-landscape-big": true,
    "tiles-portrait": true,
    "tiles-portrait-big": true,
} satisfies Record<CategoryViewMode, true>;

/** A mode that this version does not know stays in the file and counts as not set. */
function isViewMode(value: unknown): value is CategoryViewMode {
    return typeof value === "string" && Object.hasOwn(VIEW_MODES, value);
}

function parseViewModes(text: string): DataParse<ViewModes> {
    try {
        const value: unknown = JSON.parse(text);
        if (!value || typeof value !== "object" || Array.isArray(value)) {
            return { ok: false, problem: { error: "Not a list of folders." } };
        }
        return { ok: true, value: value as ViewModes };
    } catch (error: unknown) {
        return { ok: false, problem: { error: errMessage(error) } };
    }
}

class FolderViewModeService {
    private modes: ViewModes = {};
    /**
     * Choices of this window that are not written yet. A read applies them and does not wait for the save: a folder
     * opened right after a choice inherits it without showing another mode first.
     */
    private readonly unsaved = new Set<DataChange<ViewModes>>();
    private readonly file = new WatchedDataFile<ViewModes>({
        fileName: FILE_NAME,
        watchName: "folder view modes",
        debounceMs: 200,
        createMissing: false,
        defaultValue: () => ({}),
        parse: parseViewModes,
        serialize: (value) => JSON.stringify(value, null, 2),
        onValue: (value) => { this.modes = value; },
    });

    /** Get the effective view mode for a folder (walks up ancestors). */
    async getViewMode(folderPath: string): Promise<CategoryViewMode> {
        if (!folderPath) return "list";
        // Not read (locked): tried again next time.
        if (!(await this.file.ensureRead())) return "list";
        const modes = [...this.unsaved].reduce((value, change) => change(value), this.modes);
        return this.resolveViewMode(modes, folderPath);
    }

    /**
     * Set view mode for a folder. Removes entry if same as inherited from parent.
     * Never rejects: a failed save is reported.
     */
    setViewMode(folderPath: string, mode: CategoryViewMode): Promise<void> {
        if (!folderPath) return Promise.resolve();
        const key = normalizePath(folderPath);
        const change: DataChange<ViewModes> = (modes) => {
            const parent = getParentPath(key);
            // A root has no parent; its own entry is not what it inherits.
            const inherited = parent === key ? "list" : this.resolveViewMode(modes, parent);
            const next = { ...modes };
            if (mode === inherited) delete next[key];
            else next[key] = mode;
            return next;
        };
        this.unsaved.add(change);
        // Other windows write this file too: no one may write between the read and the write.
        return underWindowLock(`persephone:${FILE_NAME}`, () => this.file.commit(change))
            .catch((error: unknown) => reportSaveFailed(FILE_NAME, error))
            .finally(() => { this.unsaved.delete(change); });
    }

    /** Resolve view mode by walking up the path hierarchy. */
    private resolveViewMode(modes: ViewModes, folderPath: string): CategoryViewMode {
        let current = normalizePath(folderPath);
        while (current) {
            const mode = modes[current];
            if (isViewMode(mode)) return mode;
            const parent = getParentPath(current);
            if (parent === current) break; // root
            current = parent;
        }
        return "list";
    }
}

/** Normalize path separators to forward slashes and lowercase for consistent lookup. */
function normalizePath(p: string): string {
    const normalized = toForwardSlashPath(p);
    return pathsAreCaseInsensitive ? normalized.toLowerCase() : normalized;
}

/** Get parent path. Returns same path for root (e.g., "d:/"). */
function getParentPath(p: string): string {
    const lastSlash = p.lastIndexOf("/");
    if (lastSlash <= 0) return p;
    // Handle "d:/" root
    if (p[lastSlash - 1] === ":") return p.slice(0, lastSlash + 1);
    return p.slice(0, lastSlash);
}

export const folderViewModeService = new FolderViewModeService();
