/**
 * Toolset trust / registration. A toolset's tools are run via `tools.execute`, which is arbitrary RCE, so a
 * toolset is only known + runnable once its folder has been registered here. Registration ≡ trust: this one list is
 * both "the toolsets Persephone knows about" and "the toolsets it is allowed to run". Trust is NEVER read from a
 * toolset's manifest or any in-folder file — a copied toolset must not be able to self-trust. It is always a user
 * action: the confirmation dialog on agent-initiated registration or the management UI.
 *
 * Main owns the list (`main/toolsets/toolset-trust-service.ts`); this is each window's mirror of it.
 * Matching is by exact folder, NOT the board registry's inherited/outer-wins containment: a registered path is a
 * toolset *leaf*, and parent-folder inheritance would collapse a nested or sibling toolset out of enumeration.
 *
 * This module is intentionally NOT exposed on the `app` object model or any script `.d.ts` —
 * a script must never be able to silently self-trust.
 */
import type { ToolsetTrustSnapshot } from "../../../ipc/api-types";
import { api } from "../../../ipc/renderer/api";
import rendererEvents from "../../../ipc/renderer/renderer-events";
import { MainSnapshotMirror } from "../../core/state/MainSnapshotMirror";
import { fpNormalizeForCompare } from "../../core/utils/file-path";

class ToolsTrust extends MainSnapshotMirror<ToolsetTrustSnapshot> {
    constructor() { super({ revision: 0, paths: [] }); }

    protected fetch(): Promise<ToolsetTrustSnapshot> { return api.getToolsetTrust(); }
    protected subscribeToMain(): void {
        this.attach(rendererEvents["eToolsetTrustChanged"], (snapshot) => this.apply(snapshot));
    }
    protected override revisionOf = (snapshot: ToolsetTrustSnapshot): number => snapshot.revision;

    /** Always pulls: callers expect a fresh list. */
    override load(): Promise<void> {
        return this.reload();
    }

    /** Sync check against the mirrored list (call load() first on mount). Exact match —
     *  a toolset is registered only if its own folder path is in the list (no inheritance). */
    isTrusted(toolsetRoot: string): boolean {
        const key = fpNormalizeForCompare(toolsetRoot);
        return this.snapshot.paths.some((p) => fpNormalizeForCompare(p) === key);
    }

    /** All registered toolset-root paths (sync, non-reactive). Call `load()` first. */
    listPaths(): string[] {
        return this.snapshot.paths;
    }

    /**
     * Subscribe to registration-list changes (NOT a filesystem watcher). The `registeredTools` model uses this to
     * re-enumerate when a toolset is registered / unregistered. Returns an unsubscribe function.
     */
    subscribePaths(listener: () => void): () => void {
        this.start();
        return this.state.subscribe(() => listener(), (s) => s.snapshot.revision);
    }

    /** Register (trust) a toolset folder (idempotent, exact match). Caller confirms first
     *  (the confirmation dialog / the management UI). */
    async trust(toolsetRoot: string): Promise<void> {
        this.apply(await api.trustToolset(toolsetRoot));
    }

    /** Unregister (untrust) a toolset folder (idempotent, exact match). */
    async untrust(toolsetRoot: string): Promise<void> {
        this.apply(await api.untrustToolset(toolsetRoot));
    }
}

export const toolsTrust = new ToolsTrust();
