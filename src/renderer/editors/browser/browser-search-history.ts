import { TModel } from "../../core/state/model";
import { TGlobalState } from "../../core/state/state";
import { createEchoGuard } from "../../core/utils/echo-guard";
import { FileWatcher } from "../../api/file-watcher";
import { fs } from "../../api/fs";
import { onDataPath } from "../../api/data-files";
import { reportSaveFailed } from "../../api/data-file-report";
import { settings } from "../../api/settings/settings";
import { readDataFile, writeFileAtomic } from "../../../shared/node/durable-file";
import { decodeBuffer } from "../../core/utils/text-encoding";
import { isPrivateBrowserSession, type IBrowserAccessFlags } from "./agent-access";

const MAX_ENTRIES = 2000;

function getFileName(profileName: string): string {
    // A profile name must stay one file, not a path.
    const name = (profileName || "default").replace(/\//g, "%2F").replace(/\\/g, "%5C");
    return `browserSearchHistory-${name}.txt`;
}

function parseEntries(content: string): string[] {
    return content.split("\n").map((s) => s.trim()).filter((s) => s);
}

// ============================================================================
// SearchHistoryStorage — one instance per profile, created on demand
// ============================================================================

const defaultSearchHistoryState = {
    entries: [] as string[],
};

type SearchHistoryState = typeof defaultSearchHistoryState;

class SearchHistoryStorage extends TModel<SearchHistoryState> {
    private profileName: string;
    private fileWatcher: FileWatcher | undefined;
    private readonly echoGuard = createEchoGuard<string>();
    private failing = false;

    constructor(profileName: string) {
        super(new TGlobalState(defaultSearchHistoryState));
        this.profileName = profileName;
        this.init();
    }

    private init = async () => {
        this.fileWatcher = new FileWatcher(
            await fs.dataFileName(getFileName(this.profileName)),
            this.fileChanged,
            "search history",
        );
        await this.load();
    };

    private fileChanged = async () => {
        const content = await fs.getDataFile(getFileName(this.profileName));
        if (content !== undefined && this.echoGuard.consume(content)) return;
        await this.load(content);
    };

    load = async (rawContent?: string): Promise<string[]> => {
        const fileName = getFileName(this.profileName);
        const data = rawContent ?? await fs.getDataFile(fileName);
        const entries = parseEntries(data ?? "");
        this.state.update((s) => {
            s.entries = entries;
        });
        return entries;
    };

    /** The file is the truth: a window with an old list in memory must not write removed entries back. */
    private change = async (apply: (entries: string[]) => string[]): Promise<void> => {
        this.state.update((s) => { s.entries = apply(s.entries); }); // the URL bar reads this at once
        let filePath = getFileName(this.profileName);
        try {
            filePath = await fs.dataFileName(filePath);
            await onDataPath(filePath, async () => {
                const read = await readDataFile(filePath, (content) => decodeBuffer(content).content);
                if (read.status !== "ok" && read.status !== "missing") throw read.error; // locked: never overwritten
                const entries = apply(parseEntries(read.status === "ok" ? read.value : ""));
                this.state.update((s) => { s.entries = entries; });
                if (read.status === "missing" && !entries.length) return; // nothing to create
                const content = entries.join("\n");
                this.echoGuard.arm(content);
                await writeFileAtomic(filePath, content);
            });
            this.failing = false;
        } catch (error) {
            // Callers do not wait: a failed write must not break a navigation.
            if (this.failing) return;
            this.failing = true;
            reportSaveFailed(filePath, error);
        }
    };

    add = async (query: string): Promise<void> => {
        query = query.trim();
        if (!query) return;
        await this.change((entries) => [query, ...entries.filter((e) => e !== query)].slice(0, MAX_ENTRIES));
    };

    getAll = (): string[] => {
        return this.state.get().entries;
    };

    removeMany = async (queries: string[]): Promise<void> => {
        const toRemove = new Set(queries);
        await this.change((entries) => entries.filter((e) => !toRemove.has(e)));
    };

    /** Drop the entries held in memory; the file is the manager's to delete. */
    forget = (): void => {
        this.state.update((s) => {
            s.entries = [];
        });
    };

    dispose = () => {
        this.fileWatcher?.dispose();
        // Drain the model's DisposableStore after existing teardown.
        super.dispose();
    };
}

// ============================================================================
// SearchHistoryManager — singleton lazy factory
// ============================================================================

class SearchHistoryManager {
    private storages = new Map<string, SearchHistoryStorage>();

    /** Get or create the search history of the page's profile. A private (incognito or Tor) page has none:
     *  its queries are not recorded and the profile's history is not suggested to it. */
    forSession(session: IBrowserAccessFlags & { profileName?: string }): SearchHistoryStorage | undefined {
        if (isPrivateBrowserSession(session)) return undefined;

        const profileName = session.profileName ?? "";
        // A deleted profile's open page must not create the history file again.
        if (profileName && !settings.get("browser-profiles").some((profile) => profile.name === profileName)) return undefined;
        const key = profileName || "default";
        let storage = this.storages.get(key);
        if (!storage) {
            storage = new SearchHistoryStorage(profileName);
            this.storages.set(key, storage);
        }
        return storage;
    }

    /** Remove the profile's history: its file and the entries this window holds. */
    async delete(profileName: string): Promise<void> {
        this.storages.get(profileName || "default")?.forget();
        await fs.deleteDataFile(getFileName(profileName)); // queued with the writes; a missing file is fine
    }
}

export const searchHistoryManager = new SearchHistoryManager();
