import { InternalEditorIds } from "../base/editor-ids";
import type { EditorStateBase, RestoreData } from "../base/EditorModel";
import { TextHostEditorModel } from "../base/TextHostEditorModel";
import type { EditorDescriptor, HostDescriptor } from "../../../shared/persistence";
import { TextFileModel } from "../content-host/TextFileModel";
import { fpRelative } from "../../core/utils/file-path";
import { GitTreeModel } from "../../components/git-tree";
import { CompareIcon } from "../../theme/icons";
import { git } from "../../api/git";
import { GitRepoWatch } from "../../api/git-repo-watch";
import { CoalescedRequest } from "../../core/utils/coalesced-request";
import type { ILinkDiffRevision } from "../../api/types/io.link-data";
import { toForwardSlashPath } from "../../../shared/platform";

/**
 * A revision selection for one side of the diff.
 *   - unstaged → the working tree = current editor content (live host content)
 *   - staged   → the git index (`:path`) = staged changes
 *   - head     → the last commit (`HEAD:path`)
 *   - commit   → a specific commit (`<hash>:path`); an empty `hash` means the
 *     empty tree (a root commit's absent parent → empty side)
 *
 * Aliased to the link-pipeline type `ILinkDiffRevision` so a caller can preselect
 * the comparison via `diffFrom`/`diffTo` link metadata (single source of truth).
 */
export type RevSel = ILinkDiffRevision;

export interface FileDiffEditorState extends EditorStateBase {
    /** Left / original. Default = staged (index). The `from` side is never "unstaged". */
    from: RevSel;
    /** Right / modified. Default = unstaged (working tree). Editable only when "unstaged". */
    to: RevSel;
    /** Whether the file has staged changes (index ≠ HEAD). When false the pickers
     *  hide the "Staged" option (it would just show HEAD). Detected on adopt;
     *  derived (not persisted). */
    hasStaged: boolean;
    /** Nobody chose `from`: it follows the staged state while `to` is Unstaged. */
    fromIsDefault: boolean;
    /** Counts the refreshes, so that the moving revisions are read again; not persisted. */
    refreshCount: number;
}

export const defaultFileDiffEditorState: FileDiffEditorState = {
    id: "",
    title: "",
    modified: false,
    secondaryView: undefined,
    from: { kind: "staged" },
    to: { kind: "unstaged" },
    hasStaged: false,
    fromIsDefault: true,
    refreshCount: 0,
};

/** What the repository says about the file. */
interface RepoFacts {
    hasStaged: boolean;
    latest: RevSel;
}

/**
 * File Diff editor.
 *
 * A host-adopting (`hasContentHost: true`) editor surfaced via the editor switch
 * for any text file in a git repo. Renders a Monaco diff of the file between two
 * selected revisions (`from`/`to`). Structurally mirrors `MarkdownEditor`: it
 * adopts the shared `TextFileModel` via `CONTENT_HOST_TRAIT`, so the user can
 * switch back to Text Editor / Preview. The body (Monaco diff + from/to pickers)
 * lives in `FileDiffBody`.
 */
export class FileDiffEditor extends TextHostEditorModel<FileDiffEditorState> {
    readonly editorId = InternalEditorIds.fileDiff;
    protected readonly displayName = "File Diff";

    private _diffStateReady = false;
    /** One read at a time, so a repository that keeps changing still gets answers. */
    private readonly repoFacts = new CoalescedRequest<RepoFacts | null>(
        () => this.readRepoFacts(),
        (facts) => this.applyRepoFacts(facts),
        (error) => console.error("File Diff: reading the repository failed", error),
    );
    private readonly repoWatch = new GitRepoWatch(() => this.refresh(true), "git diff");

    /** Single file-scoped commit-list model (model-view), shared by both toolbar
     *  popovers AND the "Revisions" secondary panel. All three render the
     *  same single-file history; selection is a render prop (`selectedHash` /
     *  `sideSelect`), not model state, so one model backs them all. Owned here so
     *  it survives popover open/close; loaded eagerly in `configureForRepo` (the
     *  panel is visible as soon as the diff opens). */
    readonly fileTree = new GitTreeModel();

    getIconElement = (): SVGElement | undefined => CompareIcon.createElement({ width: 16, height: 16 });

    /** True only after the attached host's repository-backed revisions resolve. */
    get diffStateReady(): boolean {
        return this._host !== null && this._diffStateReady;
    }

    // ── Diff helpers (consumed by the body) ─────────────────────────────

    /** Repo top-level for the host's file, or undefined when not in a repo. */
    get repoRoot(): string | undefined {
        return this._host?.state.get().gitRepo?.root;
    }

    /** Repo-relative path (forward-slashed for git), or undefined. */
    get relPath(): string | undefined {
        const root = this.repoRoot;
        const filePath = this.filePath;
        if (!root || !filePath) return undefined;
        const relativePath = fpRelative(root, filePath);
        return toForwardSlashPath(relativePath);
    }

    get language(): string | undefined {
        return this._host?.state.get().language;
    }

    setFrom = (sel: RevSel): void => {
        this.state.update((s) => { s.from = sel; s.fromIsDefault = false; });
    };

    setTo = (sel: RevSel): void => {
        this.state.update((s) => { s.to = sel; });
    };

    /**
     * Apply a caller-chosen comparison from link metadata. Called once,
     * right after a fresh File Diff editor is constructed on open (the open
     * pipeline never calls this on a reuse/activate path). A given `from` is a choice,
     * so a later refresh keeps it. A no-op when neither side is given.
     */
    applyDiffRevisions = (from?: RevSel, to?: RevSel): void => {
        if (!from && !to) return;
        this.state.update((s) => {
            if (from) {
                s.from = from;
                s.fromIsDefault = false;
            }
            if (to) s.to = to;
        });
    };

    /** Point the commit list, the watch and the defaults at the current repo/file. Called on
     *  adopt and again when git detection lands (restore). Eagerly reloads so the "Revisions"
     *  panel shows history immediately; the popovers' lazy `ensureLoaded()` then finds it. */
    private configureForRepo(): void {
        this._diffStateReady = false;
        this.repoFacts.cancel();
        this.repoWatch.watch(this._host?.state.get().gitRepo?.commonDir);
        this.fileTree.configure(this.repoRoot, this.relPath);
        void this.fileTree.reload();
        void this.repoFacts.run();
    }

    /** Read what the repository holds now: the commit list, `hasStaged` and the moving revisions.
     *  The diff stays ready, and a chosen revision stays chosen. */
    refresh = (fromWatch = false): void => {
        if (fromWatch) this.fileTree.reloadFromWatch();
        else void this.fileTree.reload();
        void this.repoFacts.run();
    };

    refreshDiff(): void {
        this.refresh();
    }

    private async readRepoFacts(): Promise<RepoFacts | null> {
        const root = this.repoRoot;
        const relPath = this.relPath;
        // Repo not resolved yet (restore): the gitRepo subscription runs this again.
        if (!root || !relPath) return null;
        const [index, head, log] = await Promise.all([
            git.show(root, "", relPath),   // index (`:path`)
            git.show(root, "HEAD", relPath),
            git.log(root, { file: relPath, maxCount: 1 }),
        ]);
        const commit = log.commits[0];
        return {
            hasStaged: index !== head,
            latest: commit
                ? { kind: "commit", hash: commit.hash, shortHash: commit.shortHash }
                : { kind: "head" },
        };
    }

    /** One state update, so each side is read once. The default left side is the staged text, else
     *  the file's latest commit (a concrete hash, so the label matches the grid). */
    private applyRepoFacts(facts: RepoFacts | null): void {
        if (this._host === null) return;
        this.state.update((s) => {
            s.hasStaged = facts?.hasStaged ?? false;
            if (!facts) return;
            if (s.fromIsDefault && s.to.kind === "unstaged") {
                const next: RevSel = facts.hasStaged ? { kind: "staged" } : facts.latest;
                const same = next.kind === s.from.kind
                    && (next.kind !== "commit" || (s.from.kind === "commit" && next.hash === s.from.hash));
                if (!same) s.from = next;
            }
            if (this._diffStateReady) s.refreshCount++;
        });
        if (facts) this._diffStateReady = true;
    }

    // ── Persistence ─────────────────────────────────────────────────────

    getRestoreData(): EditorDescriptor {
        // Persist `from`/`to` so the exact comparison restores (app restart +
        // cross-window drag both use this descriptor path; ).
        const d = super.getRestoreData();
        const s = this.state.get();
        (d.state as Record<string, unknown>).from = s.from;
        (d.state as Record<string, unknown>).to = s.to;
        (d.state as Record<string, unknown>).fromIsDefault = s.fromIsDefault;
        return d;
    }

    applyRestoreData(data: RestoreData<FileDiffEditorState>): void {
        // The persistence restore path passes the full descriptor
        // (`{ editorId, id, state, host }`), so our persisted fields live under
        // `state`. Fall back to a flat shape for any direct caller.
        const d = data as unknown as {
            state?: Partial<FileDiffEditorState>;
            host?: HostDescriptor;
        } & Partial<FileDiffEditorState>;
        const st: Partial<FileDiffEditorState> = d.state ?? d;
        this.state.update((cur) => {
            if (st.title !== undefined) cur.title = st.title;
            if (st.modified !== undefined) cur.modified = st.modified;
            if (st.secondaryView !== undefined) cur.secondaryView = st.secondaryView;
            if (st.from !== undefined) {
                cur.from = st.from;
                // Pages saved without the flag: only "Staged" was surely nobody's choice.
                cur.fromIsDefault = st.fromIsDefault ?? st.from.kind === "staged";
            }
            if (st.to !== undefined) cur.to = st.to;
        });
        if (d.host) this.contentHostSlot.stash(d.host);
    }

    // ── Three-phase lifecycle ──────────────────────────────────────────

    adoptHost(host: TextFileModel): void {
        this._diffStateReady = false;
        super.adoptHost(host);

        // Detect git membership (no-op if already detected). On restore the host
        // is fresh and `gitRepo` resolves asynchronously — so (re)configure the
        // pickers + defaults both now and again when detection lands.
        void host.detectGitRepo();
        this.configureForRepo();
        this.registerHostSubscription(
            host.state.subscribe(
                () => this.configureForRepo(),
                (s) => (s as { gitRepo?: { root: string } | null }).gitRepo?.root,
            ),
        );

        // Register the "Revisions" sidebar panel (Pattern B — the main editor is
        // also its own secondary view). We do NOT
        // override `beforeNavigateAway`, so the base default clears this panel when
        // the editor stops being main — it disappears on navigation to another file
        // AND on switching the Git Diff back to the Text Editor.
        this.secondaryView = ["git-diff-revisions"];
    }

    protected onHostExtracted(): void {
        this._diffStateReady = false;
        this.repoFacts.cancel();
        this.repoWatch.dispose();
    }

    // ── Save / release / dispose ────────────────────────────────────────

    async dispose(): Promise<void> {
        this.repoFacts.cancel();
        this.repoWatch.dispose();
        this.fileTree.dispose();
        await super.dispose();
    }
}
