import type { IAiElementDeclaration } from "ai-vision";
import type { PanelKind } from "./panel-records";

export function panelElements(kind: PanelKind): readonly IAiElementDeclaration[] {
    const explorer: readonly (readonly [string, string, string?, string?])[] = [
        ["explorer-secondary-view", "The Explorer panel body.", undefined, "Explorer panel body"],
        ["explorer-header-actions", "The Explorer header actions.", undefined, "right side of the Explorer header"],
        ["explorer-up", "Move the root up.", undefined, "Explorer header actions, first"],
        ["explorer-search", "Open Search for the root.", undefined, "Explorer header actions, after Up"],
        ["explorer-boards", "Open Boards for the root.", undefined, "Explorer header actions, after Search"],
        ["explorer-collapse-all", "Collapse all (location only).", undefined, "Explorer header actions, after Boards"],
        ["explorer-close", "Close the Explorer sidebar.", undefined, "right edge of the Explorer header"],
        ["explorer-open-board", "Open a board; one per board row.", undefined, "on board rows in the Explorer body"],
        ["explorer-open-toolset", "Open a toolset; one per toolset row.", undefined, "on toolset rows in the Explorer body"],
        ["explorer-open-git", "Open a Git Tree entry; one per Git row.", undefined, "on Git rows in the Explorer body"],
        ["explorer-open-mneme", "Open a Mneme root; one per Mneme row.", undefined, "on Mneme rows in the Explorer body"],
    ] as const;
    const search: readonly (readonly [string, string, string?, string?])[] = [
        ["search-secondary-view", "The Search panel body.", undefined, "Search panel body"],
        ["search-secondary-close", "Close Search.", undefined, "right edge of the Search header"],
    ] as const;
    const boards: readonly (readonly [string, string, string?, string?])[] = [
        ["boards-empty", "The Boards empty state.", undefined, "Boards panel body, when there are no boards"],
        ["boards-empty-actions", "The empty-state actions.", undefined, "below the empty-state message"],
        ["boards-create-empty", "Create board, empty state (location only).", undefined, "empty state, first action"],
        ["boards-create-demo-empty", "Create Demo board, empty state (location only).", undefined, "empty state, after Create board"],
        ["boards-secondary-view", "The Boards panel body.", undefined, "Boards panel body"],
        ["boards-tools-switch-bar", "The Boards/Tools switch bar.", undefined, "top of the Boards panel body"],
        ["boards-close", "Close Boards.", undefined, "right edge of the Boards header"],
        ["boards-tools-switch", "Switch Boards/Tools.", undefined, "top of the Boards panel body"],
        ["boards-create", "Create board (location only).", undefined, "beside the Boards/Tools switch"],
        ["explorer-boards", "The board list; read the boards and boardEntries members for data.", undefined, "Boards panel body"],
        ["boards-board", "A permitted board leaf; repeats once per permitted board.", '[data-name="explorer-boards"]', "on permitted board rows"],
        ["boards-board-untrusted", "An untrusted discovered board leaf; repeats once per untrusted board.", '[data-name="explorer-boards"]', "on untrusted board rows"],
        ["explorer-tools", "The toolset list; read the tools member for data.", undefined, "Tools panel body"],
    ] as const;
    const git: readonly (readonly [string, string, string?, string?])[] = [
        ["git-panel", "The Git panel body.", undefined, "Git panel body"],
        ["git-panel-toolbar", "The Git panel toolbar.", undefined, "top of the Git panel body"],
        ["git-panel-tabs", "Changes/Branches/Tags tabs.", undefined, "left side of the Git toolbar"],
        ["git-branches-sort-alpha", "Ref ordering switch.", undefined, "right side of the Git toolbar, on Branches or Tags"],
        ["git-panel-header-actions", "The Git header actions.", undefined, "right side of the Git header"],
        ["git-panel-refresh", "Refresh.", undefined, "Git header actions, first"],
        ["git-panel-close", "Close the Git panel.", undefined, "far right of the Git header actions"],
        ["git-panel-repo-name", "The repository name.", undefined, "Git header, beside the title"],
        ["git-changes", "The Changes view.", undefined, "Git Changes body"],
        ["git-changes-unstaged", "The unstaged changes list.", undefined, "Git Changes body"],
        ["git-changes-staged", "The staged changes list.", undefined, "Git Changes body"],
        ["git-changes-toolbar", "The Changes toolbar.", undefined, "top of the Git Changes body"],
        ["git-changes-file", "A changed-file row; one per file.", '[data-name="git-changes-unstaged"], [data-name="git-changes-staged"]', "on each changed-file row"],
        ["git-commit", "Commit (location only).", undefined, "Git Changes toolbar"],
        ["git-stage", "Stage (location only).", undefined, "on each unstaged file row"],
        ["git-unstage", "Unstage (location only).", undefined, "on each staged file row"],
        ["git-changes-splitter", "Splitter between the change lists.", undefined, "between the Git change lists"],
        ["git-branches-tree", "The branch tree.", undefined, "Git Branches body"],
        ["git-tags-tree", "The tag tree.", undefined, "Git Tags body"],
        ["git-changes-error", "Read error line.", undefined, "top of the Git Changes body, when a read failed"],
        ["git-refs-error", "Read error line.", undefined, "top of the Git Branches or Tags body, when a read failed"],
    ] as const;
    const source: readonly (readonly [string, string, string?, string?])[] = kind === "explorer" ? explorer
        : kind === "search" ? search : kind === "boards" ? boards : kind === "git" ? git : [];
    return source.map(([name, purpose, selector, where]) => ({ name, purpose, ...(selector ? { selector } : {}), ...(where ? { where } : {}) }));
}
