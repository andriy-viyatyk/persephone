import { DirectoryWatcher } from "./file-watcher";
import { settings } from "./settings/settings";

/** Watches the folder of one repository for an editor that shows it, while Git integration is on. */
export class GitRepoWatch {
    private watcher: DirectoryWatcher | undefined;
    private watched: string | undefined;

    constructor(private readonly onChange: () => void, private readonly label: string) {}

    /** Idempotent. No folder, or Git off: stops watching. */
    watch(folder: string | undefined): void {
        const next = settings.get("git.enabled") ? folder : undefined;
        if (next === this.watched) return;
        this.dispose();
        if (!next) return;
        this.watched = next;
        this.watcher = new DirectoryWatcher(next, () => this.onChange(), 500, this.label);
    }

    dispose(): void {
        this.watcher?.dispose();
        this.watcher = undefined;
        this.watched = undefined;
    }
}
