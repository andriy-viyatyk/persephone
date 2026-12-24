import { errMessage } from "../../../shared/utils";
import { WatchedDataFile, type DataOrigin, type DataParse } from "../watched-data-file";
import { bareLevel } from "../board-vars/types";
import { isBoardSettingValue } from "../../../shared/board/board-settings-declarations";
import type { BoardSettingValue } from "../../../shared/board/board-settings-declarations";
import type { BoardSettingsChange, BoardSettingsFile } from "./types";

type BoardSettingsListener = (change: BoardSettingsChange) => void;

function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function readSettings(text: string): BoardSettingsFile {
    let parsed: unknown;
    try {
        parsed = text.trim() ? JSON.parse(text) : {};
    } catch (error: unknown) {
        throw new Error(`The board settings file contains invalid JSON: ${errMessage(error)}`, { cause: error });
    }
    if (!isPlainObject(parsed)) {
        throw new Error("The board settings file must contain a namespace object.");
    }

    const file: BoardSettingsFile = bareLevel();
    for (const [namespace, rawSettings] of Object.entries(parsed)) {
        if (!isPlainObject(rawSettings)) {
            throw new Error(`Board settings namespace ${JSON.stringify(namespace)} must be an object.`);
        }
        const settings = bareLevel<BoardSettingValue>();
        for (const [id, value] of Object.entries(rawSettings)) {
            if (!isBoardSettingValue(value)) {
                throw new Error(`Board setting ${JSON.stringify(id)} in ${JSON.stringify(namespace)} must be a string, number, or boolean.`);
            }
            settings[id] = value;
        }
        file[namespace] = settings;
    }
    return file;
}

function parseSettingsFile(text: string): DataParse<BoardSettingsFile> {
    try {
        return { ok: true, value: readSettings(text) };
    } catch (error: unknown) {
        return { ok: false, problem: { error: errMessage(error) } };
    }
}

function sameValue(left: BoardSettingValue | undefined, right: BoardSettingValue | undefined): boolean {
    return left === right;
}

function changedSettings(previous: BoardSettingsFile, next: BoardSettingsFile): BoardSettingsChange[] {
    const changes: BoardSettingsChange[] = [];
    const namespaces = new Set([...Object.keys(previous), ...Object.keys(next)]);
    for (const namespace of namespaces) {
        const previousSettings = previous[namespace] ?? bareLevel<BoardSettingValue>();
        const nextSettings = next[namespace] ?? bareLevel<BoardSettingValue>();
        const ids = new Set([...Object.keys(previousSettings), ...Object.keys(nextSettings)]);
        for (const id of ids) {
            const previousValue = previousSettings[id];
            const nextValue = nextSettings[id];
            if (!sameValue(previousValue, nextValue)) {
                changes.push({ namespace, id, value: nextValue });
            }
        }
    }
    return changes;
}

/** `undefined` removes the value, and the namespace when it becomes empty. Never changes `file`. */
function withValue(
    file: BoardSettingsFile,
    namespace: string,
    id: string,
    value: BoardSettingValue | undefined,
): BoardSettingsFile {
    const next: BoardSettingsFile = bareLevel(Object.entries(file));
    const settings = bareLevel(Object.entries(next[namespace] ?? {}));
    if (value === undefined) delete settings[id];
    else settings[id] = value;
    if (Object.keys(settings).length === 0) delete next[namespace];
    else next[namespace] = settings;
    return next;
}

/** Renderer-lifetime plaintext store for the single board-settings.json file. */
class BoardSettingsStore {
    private values: BoardSettingsFile = bareLevel();
    private readonly listeners = new Set<BoardSettingsListener>();
    private readonly file = new WatchedDataFile<BoardSettingsFile>({
        fileName: "board-settings.json",
        watchName: "board settings",
        debounceMs: 300,
        createMissing: false,
        defaultValue: () => bareLevel(),
        parse: parseSettingsFile,
        serialize: (value) => JSON.stringify(value, null, 2) + "\n",
        onValue: (value, origin) => this.publish(value, origin),
    });

    /** Start the file and its watcher before a long-lived subscriber is installed. Never rejects. */
    initialize(): Promise<void> {
        return this.file.start();
    }

    async get(namespace: string, id: string): Promise<BoardSettingValue | undefined> {
        if (!(await this.file.ensureRead())) {
            throw new Error("Failed to load board settings: board-settings.json could not be read.");
        }
        return this.values[namespace]?.[id];
    }

    set(namespace: string, id: string, value: BoardSettingValue): Promise<void> {
        return this.file.commit((current) => withValue(current, namespace, id, value));
    }

    unset(namespace: string, id: string): Promise<void> {
        return this.file.commit((current) => withValue(current, namespace, id, undefined));
    }

    onChanged(listener: BoardSettingsListener): () => void {
        this.listeners.add(listener);
        void this.file.start();
        return () => this.listeners.delete(listener);
    }

    private publish(value: BoardSettingsFile, origin: DataOrigin): void {
        const changes = changedSettings(this.values, value);
        this.values = value;
        if (origin !== "start") this.notify(changes);
    }

    private notify(changes: readonly BoardSettingsChange[]): void {
        for (const change of changes) {
            for (const listener of this.listeners) {
                try {
                    listener(change);
                } catch (error: unknown) {
                    console.error("Board settings change listener failed:", errMessage(error));
                }
            }
        }
    }
}

export const boardSettings = new BoardSettingsStore();
