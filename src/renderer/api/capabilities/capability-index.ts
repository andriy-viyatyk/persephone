import { api } from "../../../ipc/renderer/api";
import rendererEvents from "../../../ipc/renderer/renderer-events";
import { BoardRoot } from "../../../shared/board/board-root";
import { MainSnapshotMirror } from "../../core/state/MainSnapshotMirror";

export type CapabilityIndex = Awaited<ReturnType<typeof api.getCapabilityIndex>>;

export class CapabilityIndexMirror extends MainSnapshotMirror<CapabilityIndex | null> {
    constructor() { super(null); }

    protected fetch(): Promise<CapabilityIndex> { return api.getCapabilityIndex(); }
    protected override revisionOf(index: CapabilityIndex | null): number { return index?.revision ?? -1; }

    protected subscribeToMain(): void {
        this.attach(rendererEvents["eCapabilityIndexSnapshot"], (index) => this.apply(index));
        this.attach(rendererEvents["eCapabilityIndexChanged"], (revision) => this.noteRevision(revision));
    }

    registrations(): CapabilityIndex["legacyRegistrations"] {
        return this.snapshot?.legacyRegistrations ?? [];
    }

    /** The board folder behind a provider key, for a board provider of one open capability. */
    boardRootOf(provider: string, id: string): string | undefined {
        return this.snapshot?.registrations.find((entry) => entry.provider === provider && entry.id === id)?.boardRoot;
    }

    /**
     * The exact provider key of the board at `boardRoot` for one open capability, or undefined when
     * the mapping is absent, stale or ambiguous. Matches by board root equality plus id and version;
     * the provider digest is computed by main and never derived here.
     */
    boardOpenProvider(boardRoot: string, id: string, version: number): string | undefined {
        const root = BoardRoot.tryFrom(boardRoot);
        if (!root) return undefined;
        const providers = new Set<string>();
        for (const entry of this.snapshot?.registrations ?? []) {
            if (entry.origin !== "board" || entry.id !== id || entry.version !== version) continue;
            if (!entry.boardRoot || entry.methods.open?.kind !== "open") continue;
            if (root.equals(entry.boardRoot)) providers.add(entry.provider);
        }
        return providers.size === 1 ? [...providers][0] : undefined;
    }
}

export const capabilityIndex = new CapabilityIndexMirror();
