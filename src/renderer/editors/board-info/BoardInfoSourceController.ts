import { BoardRoot } from "../../../shared/board/board-root";
import { boardDataIdFromRoot } from "../../../shared/board/board-data-id";
import { TComponentState } from "../../core/state/state";
import { boardInstallRegistry } from "../../api/boards/board-install-registry";
import { BoardSourceModel } from "./BoardSourceModel";
import { BoardPublishModel } from "./BoardPublishModel";

export class BoardOperationGuard {
    readonly state = new TComponentState<{ busy: boolean }>({ busy: false });
    private active = false;

    acquire(): (() => void) | undefined {
        if (this.active) return undefined;
        this.active = true;
        this.state.update((state) => { state.busy = true; });
        return () => {
            if (!this.active) return;
            this.active = false;
            this.state.update((state) => { state.busy = false; });
        };
    }

    get busy(): boolean { return this.active; }
}

/** Root-scoped source collaborators and their shared UI operation lock. */
export class BoardInfoSourceController {
    readonly guard = new BoardOperationGuard();
    sourceModel?: BoardSourceModel;
    publishModel?: BoardPublishModel;
    private root?: string;
    private generation = 0;
    private disposed = false;
    private modelKind?: "local" | "git";
    private manifestVersion?: string;
    private eligible = false;
    private readonly unsubscribeRegistry: () => void;

    constructor(private readonly onChanged: () => Promise<void>) {
        this.unsubscribeRegistry = boardInstallRegistry.subscribeInstalled(() => {
            const root = this.root;
            // The registry just changed: re-read it without load(), which replaces the entries and would notify again.
            if (root && !this.disposed) void this.setRoot(root, this.eligible, !this.eligible, this.manifestVersion, false);
        });
    }

    get busy(): boolean { return this.guard.busy; }

    async setRoot(root: string | undefined, propsValid: boolean, missing: boolean, manifestVersion?: string, loadRegistry = true): Promise<void> {
        this.manifestVersion = manifestVersion;
        this.eligible = propsValid && !missing;
        if (this.root !== root) {
            this.root = root;
            this.generation++;
            this.disposeModels();
            this.modelKind = undefined;
        }
        const generation = this.generation;
        if (!root || !propsValid || missing || this.disposed) {
            if (missing || !propsValid) { this.disposeModels(); this.modelKind = undefined; }
            return;
        }
        if (loadRegistry) await boardInstallRegistry.load();
        if (this.disposed || generation !== this.generation || root !== this.root) return;
        const entry = boardInstallRegistry.getByRoot(root);
        const kind = entry?.source ? "git" : !entry ? "local" : undefined;
        if (kind !== this.modelKind) { this.disposeModels(); this.modelKind = kind; }
        if (entry?.source) {
            if (!this.sourceModel) this.sourceModel = new BoardSourceModel(root, this.onChanged, this.guard);
            if (!this.publishModel) this.publishModel = new BoardPublishModel({ root, mode: "git", guard: this.guard, onChanged: this.onChanged, getManifestVersion: () => this.manifestVersion });
            this.sourceModel.publisher = this.publishModel;
        } else if (!entry) {
            const id = boardDataIdFromRoot(BoardRoot.from(root));
            if (id && !this.publishModel) this.publishModel = new BoardPublishModel({ root, mode: "local", guard: this.guard, onChanged: this.onChanged, getManifestVersion: () => this.manifestVersion });
        }
    }

    dispose(): void {
        this.disposed = true;
        this.generation++;
        this.unsubscribeRegistry();
        this.disposeModels();
    }

    private disposeModels(): void {
        this.sourceModel?.dispose();
        this.sourceModel = undefined;
        this.publishModel?.dispose();
        this.publishModel = undefined;
    }
}
