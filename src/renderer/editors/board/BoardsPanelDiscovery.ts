import type { PathWatchBatch } from "../../../ipc/api-types";
import { boardRegistry } from "../../api/boards/board-registry";
import {
    discoverBoardPanelRoots,
    isBoardPanelWatchPath,
    mergeBoardPanelEntries,
    type BoardPanelEntry,
} from "../../api/boards/board-panel-discovery";
import { subscribe } from "../../api/path-watch";

export class BoardsPanelDiscovery {
    private root = "";
    private discovered: string[] = [];
    private generation = 0;
    private disposed = false;
    private scanPending = false;
    private scanInFlight = false;
    private rescanRequested = false;
    private watchEnded = false;
    private scanFailed = false;
    private ready = false;
    private watchUnsubscribe: (() => void) | undefined;
    private readonly membershipUnsubscribe: () => void;

    constructor(private readonly publishRevision: () => void) {
        this.membershipUnsubscribe = boardRegistry.subscribeMembership(() => this.publishRevision());
    }

    get entries(): BoardPanelEntry[] {
        return this.root ? mergeBoardPanelEntries(this.root, this.discovered) : [];
    }

    get isReady(): boolean { return this.ready; }

    setRoot(root: string): void {
        if (this.disposed) return;
        if (root === this.root) {
            if (!root && !this.ready) {
                this.ready = true;
                this.publishRevision();
            }
            return;
        }
        this.root = root;
        this.generation++;
        this.discovered = [];
        this.ready = !root;
        this.watchEnded = false;
        this.scanFailed = false;
        this.watchUnsubscribe?.();
        this.watchUnsubscribe = undefined;
        if (root) {
            this.startWatcher();
            void this.scan();
        }
        this.publishRevision();
    }

    retryOnShow(): void {
        if (!this.root || !(this.watchEnded || this.scanFailed) || this.scanPending) return;
        this.watchUnsubscribe?.();
        this.watchUnsubscribe = undefined;
        this.watchEnded = false;
        this.scanFailed = false;
        this.startWatcher();
        void this.scan();
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.generation++;
        this.watchUnsubscribe?.();
        this.watchUnsubscribe = undefined;
        this.membershipUnsubscribe();
    }

    private readonly handleWatchBatch = (batch: PathWatchBatch): void => {
        if (this.disposed) return;
        if (batch.ended) {
            this.watchEnded = true;
            this.scheduleScan();
            return;
        }
        if (batch.rescan || batch.changes.some(change => {
            const paths = change.type === "moved" ? [change.path, change.to] : [change.path];
            return paths.some(path => isBoardPanelWatchPath(this.root, path));
        })) this.scheduleScan();
    };

    private scheduleScan(): void {
        if (this.disposed) return;
        if (this.scanInFlight) {
            this.rescanRequested = true;
            return;
        }
        if (this.scanPending) return;
        this.scanPending = true;
        queueMicrotask(() => {
            this.scanPending = false;
            if (!this.disposed) void this.scan();
        });
    }

    private startWatcher(): void {
        const root = this.root;
        if (!root || this.disposed) return;
        this.watchUnsubscribe = subscribe(root, this.handleWatchBatch, {
            recursive: true,
            debounceMs: 500,
            // eslint-disable-next-line vanilla-view/no-hardcoded-ui-strings -- Diagnostic label, not user-facing text.
            label: "Boards panel",
        });
    }

    private async scan(): Promise<void> {
        if (this.scanInFlight) {
            this.rescanRequested = true;
            return;
        }
        const root = this.root;
        if (!root || this.disposed) return;
        this.scanInFlight = true;
        const generation = ++this.generation;
        try {
            const discovered = await discoverBoardPanelRoots(root);
            if (this.disposed || generation !== this.generation || root !== this.root) return;
            this.discovered = discovered;
            this.ready = true;
            this.scanFailed = false;
            this.publishRevision();
        } catch {
            if (this.disposed || generation !== this.generation || root !== this.root) return;
            this.scanFailed = true;
            this.publishRevision();
        } finally {
            this.scanInFlight = false;
            if (this.rescanRequested && !this.disposed) {
                this.rescanRequested = false;
                this.scheduleScan();
            }
        }
    }
}
