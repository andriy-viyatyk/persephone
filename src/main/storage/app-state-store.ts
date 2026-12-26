import path from "node:path";
import { app } from "electron";
import { readDataFileSync } from "../../shared/node/durable-file";
import { dataFileNotices } from "./data-file-notices";
import { JsonFileStore } from "./json-file-store";

type StateObject = Record<string, unknown>;

/** A key is a dot path, as `electron-store` wrote it: `dialog.lastDir.open` is nested on disk. */
const RESERVED_SEGMENTS = new Set(["__proto__", "prototype", "constructor"]);

function isStateObject(value: unknown): value is StateObject {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseState(content: Buffer): StateObject {
    const raw: unknown = JSON.parse(content.toString("utf8"));
    if (!isStateObject(raw)) throw new Error("Not a JSON object.");
    return raw;
}

function segmentsOf(key: string): string[] | undefined {
    const segments = key.split(".");
    if (!segments.some((segment) => RESERVED_SEGMENTS.has(segment))) return segments;
    console.warn(`[AppStateStore] reserved key ignored: ${key}`);
    return undefined;
}

/** The value at a dot path, through own properties only. */
function readAt(root: StateObject, key: string): unknown {
    const segments = segmentsOf(key);
    if (!segments) return undefined;
    let current: unknown = root;
    for (const segment of segments) {
        if (!isStateObject(current) || !Object.hasOwn(current, segment)) return undefined;
        current = current[segment];
    }
    return current;
}

/** Sets the value at a dot path; a missing or non-object step becomes an object. */
function writeAt(root: StateObject, key: string, value: unknown): void {
    const segments = segmentsOf(key);
    if (!segments) return;
    let current = root;
    for (const segment of segments.slice(0, -1)) {
        const next = Object.hasOwn(current, segment) ? current[segment] : undefined;
        if (isStateObject(next)) {
            current = next;
        } else {
            const created: StateObject = {};
            current[segment] = created;
            current = created;
        }
    }
    current[segments[segments.length - 1]] = value;
}

/**
 * Main's small machine state (window sizes, dialog folders, check times, the boards catalog cache) in `appState.json`.
 * Values are in memory and saved asynchronously. A file that was not read is never written: changes wait and are
 * applied to its content when a later change can read it. Nothing is read before the first use (`--profile`).
 */
class AppStateStore {
    private readonly file = new JsonFileStore<StateObject>("appState.json", {
        validate: (raw) => (isStateObject(raw) ? raw : null),
        defaultValue: () => ({}),
        onSaveError: "warn",
        notice: "main.dataResetAppState",
    });
    private values: StateObject = {};
    private loaded = false;
    private attempted = false;
    /** Changes made while the file was not read. */
    private readonly changes = new Map<string, unknown>();

    get<T>(key: string, defaultValue?: T): T | undefined {
        if (!this.attempted) this.load();
        // A copy: callers change what they get (`WindowGeometry.initialBounds`).
        return structuredClone((readAt(this.values, key) ?? defaultValue) as T | undefined);
    }

    set(key: string, value: unknown): void {
        if (!this.loaded) this.load();
        const copy = structuredClone(value);
        writeAt(this.values, key, copy);
        if (this.loaded) void this.file.save(this.values);
        else this.changes.set(key, copy);
    }

    private load(): void {
        // Only the first attempt may block for the retries (200 ms).
        const retry = !this.attempted;
        this.attempted = true;
        const own = this.file.loadSync({ retry });
        if (own.status === "locked") return;
        let values = own.value;
        // A damaged file was moved away: write at once, so the old `config.json` is not imported later.
        let write = own.status === "invalid";
        if (own.status === "missing") {
            const oldFile = path.join(app.getPath("userData"), "config.json");
            const old = readDataFileSync(oldFile, parseState, { retry });
            if (old.status === "locked") return;
            if (old.status === "invalid") dataFileNotices.report("main.dataOldAppStateUnreadable", { copy: oldFile });
            if (old.status === "ok") values = old.value;
            write = true; // The new file exists from now on: the old one is read, and reported, once.
        }
        for (const [key, value] of this.changes) writeAt(values, key, value);
        if (this.changes.size) write = true;
        this.changes.clear();
        this.values = values;
        this.loaded = true;
        if (write) void this.file.save(values);
    }
}

export const appStateStore = new AppStateStore();
