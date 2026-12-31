import { RootsTree, type RootsTreeOptions, type RootsTreeRow } from "../../components/RootsTree";
import { subscribeBoardIconChanges } from "../../components/icons/board-icon-cache";
import { createBoardGlyphElement } from "../../components/icons/board-glyph-element";
import { fpBasename } from "../../core/utils/file-path";
import { t } from "../../../shared/i18n/t";
import { boardIdentity } from "./board-identity";
import "./BoardsTree.css";

export interface BoardsTreeOptions extends Omit<RootsTreeOptions, "roots"> {
    boards: string[];
    isTrusted: (root: string) => boolean;
}

/** An untrusted board doesn't choose what the list calls it. */
const withRoots = (options: BoardsTreeOptions): BoardsTreeOptions & RootsTreeOptions => ({
    ...options,
    tooltipOf: (root) => (options.isTrusted(root) ? undefined : t("explorer.boardNotTrusted")),
    roots: options.boards.map((root) => ({ root, label: options.isTrusted(root) ? boardIdentity.name(root) : fpBasename(root) })),
});

export class BoardsTree extends RootsTree {
    private boards: BoardsTreeOptions;

    public constructor(options: BoardsTreeOptions) {
        super("boards-tree", withRoots(options), { compact: true });
        this.boards = options;
    }

    protected override onMount(): void {
        super.onMount();
        this.own(subscribeBoardIconChanges(() => this.refreshIcons()));
        this.own(boardIdentity.onChanged((event) => {
            if (event.kind === "text") this.showBoards(this.boards);
        }));
    }

    public showBoards(options: BoardsTreeOptions): void {
        this.boards = options;
        this.show(withRoots(options));
    }

    protected override createLeafIcon(root: string): Element {
        return createBoardGlyphElement(root, 16);
    }

    protected override showItem(element: HTMLElement, row: RootsTreeRow): void {
        super.showItem(element, row);
        const isUntrusted = row.root !== undefined && !this.boards.isTrusted(row.root);
        element.toggleAttribute("data-untrusted", isUntrusted);
        if (row.root) element.dataset.name = isUntrusted ? "boards-board-untrusted" : "boards-board";
        else delete element.dataset.name;
    }
}
