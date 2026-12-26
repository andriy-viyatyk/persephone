/**
 * Base of the three Git models (history, changes, refs). Owns every read rule: the settings and
 * probe gate, dropping overtaken answers, keeping the last lists when a read fails, and ending the
 * read's busy flags.
 */
import { TComponentState } from "../../core/state/state";
import { TModel } from "../../core/state/model";
import { LatestRequest } from "../../core/utils/latest-request";
import { settings } from "../../api/settings/settings";
import { git } from "../../api/git";
import { ui } from "../../api/ui";
import { errMessage } from "../../../shared/utils";
import { t } from "../../../shared/i18n/t";
import type { GitMutationResult } from "../../../ipc/git-ipc";

export interface GitRepoState {
    /** A read is in flight. */
    loading: boolean;
    /** `false` → Git Integration off or Git not installed; the lists are empty. */
    gitOk: boolean;
    /** Git's message when the newest read failed; the lists are the older ones. */
    error?: string;
}

/** What `load` found: a failure, or how to write the good answer. */
export type GitRead<S> = { error: string } | { apply: (state: S) => void };

export type GitFailureKey =
    | "menus.failStage"
    | "menus.failUnstage"
    | "menus.failReset"
    | "menus.failCreateBranch"
    | "menus.failCommit"
    | "menus.failFetch";

export abstract class GitRepoModel<S extends GitRepoState> extends TModel<S> {
    protected repoRoot: string | undefined;
    private _stale = false;
    private readonly requests = new LatestRequest();
    /** Newest started read, while it runs. */
    private inFlight: Promise<void> | undefined;
    /** Newest read that did not come from the watcher. */
    private explicit: Promise<void> = Promise.resolve();
    /** A watcher reload is waiting for the running read. */
    private again = false;

    constructor(defaults: S) {
        super(new TComponentState<S>({ ...defaults }));
    }

    /** A repository change happened while the data was not shown; cleared by the next read. */
    get stale(): boolean {
        return this._stale;
    }

    /** Mark the data possibly out-of-date without fetching (nothing shows it). */
    markStale(): void {
        this._stale = true;
    }

    /** Point the model at a repo. Resets the data when the target changes. */
    configure(repoRoot: string | undefined): void {
        if (this.repoRoot === repoRoot) return;
        this.retarget(repoRoot);
    }

    protected retarget(repoRoot: string | undefined): void {
        this.repoRoot = repoRoot;
        this._stale = false;
        this.requests.cancel();
        this.inFlight = undefined;
        this.again = false;
        this.write((s) => {
            this.clear(s);
            s.error = undefined;
            s.loading = false;
            this.settle(s);
        });
    }

    /**
     * Read now, overtaking a running read. Resolves when the state comes from a read that started at
     * or after this call, or the model was retargeted or disposed. Never rejects.
     */
    reload = (): Promise<void> => {
        void this.start(false);
        return this.settled();
    };

    /**
     * The watcher's reload. It waits for a running read instead of overtaking it, so a repository that
     * changes faster than it can be read still shows answers.
     */
    reloadFromWatch(): void {
        if (this.inFlight) this.again = true;
        else void this.start(true);
    }

    /** Toast a failed mutation; returns whether it succeeded. */
    protected report(result: GitMutationResult, failureKey: GitFailureKey): boolean {
        if (!result.ok) void ui.notify(t(failureKey, { error: result.error || "unknown error" }), "error");
        return result.ok;
    }

    /** Run a mutation, toast its failure, then reload (also on failure: it shows the true state). */
    protected async mutate(run: () => Promise<GitMutationResult>, failureKey: GitFailureKey): Promise<boolean> {
        const ok = this.report(await run(), failureKey);
        await this.reload();
        return ok;
    }

    /** State write guarded against late async writes after dispose. */
    protected write(recipe: (state: S) => void): void {
        if (!this.isLive) return;
        this.state.update(recipe);
    }

    dispose(): void {
        this.isLive = false;
        this.requests.cancel();
        this.again = false;
        super.dispose();
    }

    /** Read the repository. Called only with Git enabled and installed. */
    protected abstract load(root: string, fromWatch: boolean): Promise<GitRead<S>>;

    /** Empty the data. */
    protected abstract clear(state: S): void;

    /** End a subclass's own busy flags of a read. */
    protected settle(_state: S): void {
        // No own flags by default.
    }

    private start(fromWatch: boolean): Promise<void> {
        if (!this.isLive) return Promise.resolve();
        // This read is newer than any queued change.
        this.again = false;
        this._stale = false;
        const run = this.read(fromWatch).finally(() => {
            if (this.inFlight !== run) return;
            this.inFlight = undefined;
            if (this.again && this.isLive) void this.start(true);
        });
        this.inFlight = run;
        if (!fromWatch) this.explicit = run;
        return run;
    }

    private read(fromWatch: boolean): Promise<void> {
        return this.requests.run<GitRead<S> | { gitOff: boolean }>(
            async () => {
                const root = this.repoRoot;
                const enabled = settings.get("git.enabled");
                if (!enabled || !root) return { gitOff: !enabled };
                this.write((s) => { s.loading = true; });
                const probe = await git.probe();
                if (!probe.installed) return { gitOff: true };
                return this.load(root, fromWatch);
            },
            (answer) => this.write((s) => {
                if ("gitOff" in answer) {
                    s.gitOk = !answer.gitOff;
                    this.clear(s);
                    s.error = undefined;
                } else if ("error" in answer) {
                    s.gitOk = true;
                    s.error = answer.error;
                } else {
                    s.gitOk = true;
                    answer.apply(s);
                    s.error = undefined;
                }
                s.loading = false;
                this.settle(s);
            }),
            (error) => this.write((s) => {
                s.error = errMessage(error);
                s.loading = false;
                this.settle(s);
            }),
        );
    }

    private async settled(): Promise<void> {
        let seen: Promise<void>;
        do {
            seen = this.explicit;
            await seen;
        } while (seen !== this.explicit);
    }
}
