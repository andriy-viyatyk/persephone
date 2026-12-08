import { normalizeBoardPageTitle } from "../../../../shared/board/board-page-title";
import { readBoardManifest } from "../../../api/boards/board-manifest-io";
import type { IState } from "../../../core/state/state";
import { fpBasename } from "../../../core/utils/file-path";
import type { BoardEditorState } from "../BoardEditorModel";

export interface BoardPageTitleOptions {
    state: IState<BoardEditorState>;
    currentFilePath: () => string | undefined;
    isDisposed: () => boolean;
    setDisplayNameEnglish: (name: string) => void;
}

/** Owns board manifest title refresh and a board's persisted page-title override. */
export class BoardPageTitle {
    constructor(private readonly options: BoardPageTitleOptions) { }

    refreshCurrent(): void {
        const state = this.options.state.get();
        if (!state.boardRoot || this.options.currentFilePath() || state.folderPath) return;
        void this.refresh(state.boardRoot, fpBasename(state.boardRoot));
    }

    async set(value: unknown): Promise<void> {
        const title = normalizeBoardPageTitle(value);
        const state = this.options.state.get();
        if (!state.boardRoot || this.options.currentFilePath() || state.folderPath) return;
        if (title !== undefined) {
            this.options.state.update((current) => {
                current.boardPageTitle = title;
                current.title = title;
            });
            return;
        }
        const root = state.boardRoot;
        const fallbackTitle = fpBasename(root);
        this.options.state.update((current) => {
            delete current.boardPageTitle;
            current.title = current.manifestTitle ?? fallbackTitle;
        });
        await this.refresh(root, fallbackTitle);
    }

    /** Refresh the cached manifest identity and apply it only when the page title is still owned. */
    async refresh(boardRoot: string, fallbackTitle: string): Promise<void> {
        const manifestName = (await readBoardManifest(boardRoot))?.name?.trim();
        if (this.options.isDisposed()) return;
        const state = this.options.state.get();
        if (state.boardRoot !== boardRoot || this.options.currentFilePath() || state.folderPath) return;
        const resolvedName = manifestName || fallbackTitle;
        this.options.setDisplayNameEnglish(resolvedName);
        if (state.boardPageTitle !== undefined) {
            this.options.state.update((current) => { current.manifestTitle = resolvedName; });
            return;
        }
        const owned = state.title === fallbackTitle || state.manifestTitle === undefined || state.title === state.manifestTitle;
        if (!owned) return;
        if (state.title === resolvedName && state.manifestTitle === resolvedName) return;
        this.options.state.update((current) => {
            current.title = resolvedName;
            current.manifestTitle = resolvedName;
        });
    }

    /** File and folder boards keep their source title; discard a restored plain-board override. */
    discardOverride(): void {
        if (this.options.state.get().boardPageTitle === undefined) return;
        this.options.state.update((state) => { delete state.boardPageTitle; });
    }
}
