import { ListenerList } from "../../core/state/listener-list";
import { afterPaint } from "../../core/utils/scheduling";
import { boardDisplayText, boardMetadataKeys, ensureBoardDisplayText, onBoardDisplayTextChanged } from "../../api/boards/board-display-text";
import { readBoardManifest } from "../../api/boards/board-manifest-io";
import { boardReadQueue } from "../../api/boards/board-read-queue";
import { fpBasename } from "../../core/utils/file-path";
import { createBoardGlyphElement } from "../../components/icons/board-glyph-element";
import { subscribeBoardIconChanges } from "../../components/icons/board-icon-cache";

/** The roots of the boards whose name (or other text) and whose icon changed since the last notification. */
export interface BoardIdentityChanges {
    readonly texts: ReadonlySet<string>;
    readonly icons: ReadonlySet<string>;
}

type BoardIdentityListener = (changes: BoardIdentityChanges) => void;

/** Shared board identity snapshots and notifications for shell surfaces. */
export class BoardIdentity {
    private readonly warmedRoots = new Set<string>();
    private readonly manifestNames = new Map<string, string>();
    private readonly listeners = new ListenerList<BoardIdentityListener>();
    private changes: { texts: Set<string>; icons: Set<string> } | undefined;

    public constructor() {
        onBoardDisplayTextChanged((root, reason) => {
            if (reason === "invalidate") this.warmedRoots.clear();
            this.report("texts", root);
        });
        subscribeBoardIconChanges((root) => this.report("icons", root));
    }

    public displayName(root: string, fallback = fpBasename(root)): string {
        this.warm(root);
        return boardDisplayText(root, boardMetadataKeys.name, fallback);
    }

    public manifestName(root: string): string {
        this.warm(root);
        return this.manifestNames.get(root) || fpBasename(root);
    }

    /** The board's name: translated when a pack has it, else the manifest name, else the folder name. */
    public name(root: string): string {
        return this.displayName(root, this.manifestName(root));
    }

    public glyph(root?: string, size?: number): Element {
        return size === undefined ? createBoardGlyphElement(root) : createBoardGlyphElement(root, size);
    }

    public warm(root: string): void {
        if (this.warmedRoots.has(root)) return;
        this.warmedRoots.add(root);
        void boardReadQueue.run(async () => {
            const manifest = await readBoardManifest(root);
            if (!manifest) return;
            const name = manifest.name?.trim() || fpBasename(root);
            if (this.manifestNames.get(root) !== name) {
                this.manifestNames.set(root, name);
                // A surface that already resolved the table gets no event from it.
                this.report("texts", root);
            }
            await ensureBoardDisplayText(root, manifest);
        }).catch(() => {});
    }

    /**
     * At most one notification per frame. Every board reports its name and its icon on its own, so a list
     * of all boards shown for the first time would otherwise be built again several times for each of them.
     */
    private report(kind: keyof BoardIdentityChanges, root: string): void {
        if (!this.changes) {
            this.changes = { texts: new Set(), icons: new Set() };
            afterPaint(() => {
                const changes = this.changes;
                this.changes = undefined;
                if (!changes) return;
                this.listeners.dispatchSync((listener) => listener(changes), (error) => console.error("Board identity listener failed", error));
            });
        }
        this.changes[kind].add(root);
    }

    public onChanged(listener: BoardIdentityListener): () => void {
        return this.listeners.add(listener);
    }
}

export const boardIdentity = new BoardIdentity();
