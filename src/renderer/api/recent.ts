import { SerialQueue } from "../../shared/serial-queue";
import { TGlobalState } from "../core/state/state";
import { fs } from "./fs";
import type { IRecentFiles } from "./types/recent";

const recentFileName = "recentFiles.txt";

interface RecentFilesState {
    files: string[];
}

const defaultRecentFilesState: RecentFilesState = {
    files: [],
};

class RecentFiles implements IRecentFiles {
    private readonly state = new TGlobalState(defaultRecentFilesState);
    /** Each change reads the file, then writes it. */
    private readonly changes = new SerialQueue();

    get files(): string[] {
        return this.state.get().files;
    }

    async load(): Promise<void> {
        const data = await fs.getDataFile(recentFileName);
        const files = (data ?? "").split("\n").map((f) => f.trim()).filter((f) => f);
        this.state.update((s) => {
            s.files = files;
        });
    }

    add(filePath: string): Promise<void> {
        return this.changes.run(async () => {
            const added = filePath.trim();
            if (!added) {
                return;
            }
            await this.load();
            const files = this.state.get().files;
            let newFiles = [added, ...files.filter((f) => f !== added)];
            if (newFiles.length > 100) {
                newFiles = newFiles.slice(0, 100);
            }
            this.state.update((s) => {
                s.files = newFiles;
            });
            await fs.saveDataFile(recentFileName, newFiles.join("\n"));
        });
    }

    remove(filePath: string): Promise<void> {
        return this.changes.run(async () => {
            await this.load();
            const files = this.state.get().files;
            const newFiles = files.filter((f) => f !== filePath);
            this.state.update((s) => {
                s.files = newFiles;
            });
            await fs.saveDataFile(recentFileName, newFiles.join("\n"));
        });
    }

    clear(): Promise<void> {
        return this.changes.run(async () => {
            this.state.update((s) => {
                s.files = [];
            });
            await fs.saveDataFile(recentFileName, "");
        });
    }
}

export const recent = new RecentFiles();
