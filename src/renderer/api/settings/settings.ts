import { t } from "../../../shared/i18n/t";
import { TGlobalState } from "../../core/state/state";
import { Subscription } from "../../core/state/events";
import { wrapSubscription } from "../internal";
import type { ISettings } from "../types/settings";
import { load as loadUiPreferences } from "../ui-preferences";
import { AppSettingsKey, AppSettingsState, defaultSettings, SETTINGS_SCHEMA } from "./settings-schema";
import { parseSettingsFile, serializeSettings, type SettingsValues } from "./settings-file";
import { WatchedDataFile, type DataOrigin, type DataParseProblem } from "../watched-data-file";
import { assertValueType } from "../../../shared/value-type";
// =============================================================================
const settingsFileName = "appSettings.json";

/** What a missing file means: the same as an empty object. */
function missingFileSettings(): SettingsValues {
    const parsed = parseSettingsFile("{}");
    return parsed.ok ? parsed.value : defaultSettings;
}

const problemParams = (problem: DataParseProblem) =>
    ({ line: problem.line ?? 1, column: problem.column ?? 1, error: problem.error });

function settingsValueEqual(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
    return JSON.stringify(a) === JSON.stringify(b);
}

// Implementation
// =============================================================================

class Settings implements ISettings {
    readonly onChanged;

    private readonly state = new TGlobalState({ settings: defaultSettings });
    private readonly _initPromise: Promise<void>;
    /** A damaged file was set aside at start; cleared when a file written by someone else is read. */
    private setAside = false;
    private readonly file = new WatchedDataFile<SettingsValues>({
        fileName: settingsFileName,
        watchName: "settings",
        debounceMs: 300,
        defaultValue: missingFileSettings,
        parse: parseSettingsFile,
        serialize: serializeSettings,
        onValue: (value, origin) => this.applyFileValue(value, origin),
        messages: {
            invalidAtStart: (problem, copy) => {
                this.setAside = true;
                return t("api.settingsInvalidAtStart", { ...problemParams(problem), copy });
            },
            invalidRunning: (problem) => t("api.settingsInvalidRunning", problemParams(problem)),
            keptBeforeSave: (copy) => t("api.settingsKeptAside", { copy }),
        },
    });

    constructor() {
        this.onChanged = wrapSubscription(this._onChanged);
        this._initPromise = this.init();
    }

    /** False: the network settings are not the user's, so no browser page may use them. */
    get routesKnown(): boolean {
        return this.file.isRead && !this.setAside;
    }

    /** Wait until settings are loaded from disk. */
    wait = async (): Promise<void> => {
        await this._initPromise;
    };

    get theme(): string {
        return this.state.get().settings["theme"];
    }

    get language(): string {
        return this.state.get().settings["language"];
    }

    set language(value: string) {
        assertValueType("language", value, "string");
        this.set("language", value);
    }

    get<K extends AppSettingsKey>(key: K): AppSettingsState["settings"][K];
    /**
     * Arbitrary-key escape hatch. The default stays `unknown` **deliberately** — do not widen it
     * to `any`.
     *
     * Callers reading a key outside the typed union must opt into a narrow type at the call site,
     * for example `settings.get<string>(key)`.
     */
    get<T = unknown>(key: string): T;
    get(key: string) {
        return this.state.get().settings[key as AppSettingsKey];
    }

    watch<K extends AppSettingsKey>(
        key: K,
        callback: (value: AppSettingsState["settings"][K]) => void,
    ): () => void {
        return this._onChanged.subscribe((change) => {
            if (change.key === key) callback(change.value as AppSettingsState["settings"][K]);
        });
    }

    set<K extends AppSettingsKey>(key: K, value: AppSettingsState["settings"][K]): void;
    set<T = unknown>(key: string, value: T): void;
    set(key: string, value: unknown): void {
        const entry = SETTINGS_SCHEMA[key as AppSettingsKey];
        if (entry && "normalize" in entry && entry.normalize && key !== "editor-categories") value = entry.normalize(value);
        this.state.update((s) => {
            (s.settings as Record<string, unknown>)[key] = value;
        });
        // Queued before the event: a subscriber that sets this key again must win in the file too.
        this.file.change((current) => ({ ...current, [key]: value }));
        this._onChanged.send({ key, value });
    }

    get settingsFilePath(): string {
        return this.file.filePath;
    }

    /** Create the settings file if there is none (it is moved away when it cannot be read at start). */
    ensureExists = (): Promise<void> => this.file.ensureExists();

    // -------------------------------------------------------------------------
    // Internal
    // -------------------------------------------------------------------------

    private readonly _onChanged = new Subscription<{ key: string; value: unknown }>();

    private init = async () => {
        await loadUiPreferences();
        await this.file.start();
    };

    /**
     * Take over what the file holds, with the changes that are not saved yet on top.
     *
     * A change event is sent for a reload and for a save (which merges what was changed in the file). The
     * distinction matters: settings that merely get *read* (theme, paths, search config) take effect from the
     * state update alone, but settings that *do* something — starting the MCP server, the browser tools,
     * Mneme — are actuated by settings-change subscribers (see `settings-effects.ts`). Without an emit here,
     * editing `appSettings.json` on disk would flip the value and the Settings UI toggle while the server
     * stayed down: it would look like it worked. Editing the file is the one way an agent can turn MCP on
     * *before* it has MCP, so this path has to work.
     *
     * The initial load must NOT emit — startup already starts MCP/Mneme explicitly after `settings.wait()`,
     * and emitting would start them a second time.
     */
    private applyFileValue(value: SettingsValues, origin: DataOrigin): void {
        // The app's own rewrite is an echo and does not arrive as a reload: the user restored the file.
        if (origin === "reload") this.setAside = false;
        const previous = this.state.get().settings as Record<string, unknown>;
        const next = { ...value } as Record<string, unknown>;
        // Union of both key sets: a key deleted from the file reverts to its default,
        // which is as much a change as an edited one.
        const changed = [...new Set([...Object.keys(previous), ...Object.keys(next)])].filter((key) => {
            if (!settingsValueEqual(previous[key], next[key])) return true;
            // An equal value keeps its identity, so a save does not look like a change to subscribers.
            if (key in next) next[key] = previous[key];
            return false;
        });
        if (!changed.length) return;
        this.state.update((s) => {
            s.settings = next as SettingsValues;
        });
        if (origin === "start") return;
        for (const key of changed) this._onChanged.send({ key, value: next[key] });
    }

    /** Rejects when the file cannot be written. */
    flushSave = (): Promise<void> => this.file.flush();
}

export const settings = new Settings();

export async function flushSettingsSave(): Promise<void> {
    await settings.flushSave();
}
