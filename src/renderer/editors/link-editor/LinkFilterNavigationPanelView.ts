import type { ILink } from "../../api/types/io.tree";
import type { GridModelCapability } from "../../view/pooled-row-host";
import { createPanelElement } from "../../controls/panel-style";
import { Splitter, type SplitterSize } from "@persephone-ui/core";
import { nameElement } from "../../view/name-element";
import { VanillaView } from "../../view/vanilla-view";
import { LinksListView } from "./LinksListView";
import type { LinksListProps } from "./LinksList";
import { LinkEditor, type LinkEditorState } from "./LinkEditor";

interface NavigationTopViewHandle {
    root: HTMLElement;
    mount(): void;
    dispose(): void;
}

interface NavigationTopViewAdapter {
    create(): NavigationTopViewHandle;
    update(): void;
}

export interface LinkFilterNavigationStrategy {
    name: "tags" | "hostnames";
    topView(editor: LinkEditor): NavigationTopViewAdapter;
    selectedKey(state: LinkEditorState): string;
    itemsFor(editor: LinkEditor, key: string): ILink[];
    sourceId: "link-tag" | "link-hostname";
}

interface NavigationState {
    selectedKey: string;
    links: ILink[];
    selectedLinkId: string;
    allTags: string[];
}

interface LinkFilterNavigationPanelProps {
    editor: LinkEditor;
    strategy: LinkFilterNavigationStrategy;
}

export class LinkFilterNavigationPanelView extends VanillaView<LinkFilterNavigationPanelProps> {
    private readonly topPanel: HTMLDivElement;
    private topView: NavigationTopViewHandle | undefined;
    private topViewAdapter: NavigationTopViewAdapter | undefined;
    private splitter: Splitter | undefined;
    private bottomPanel: HTMLDivElement | undefined;
    private linksList: LinksListView | undefined;
    private gridModel: GridModelCapability | undefined;
    /** The filter and the link that the list was scrolled to. After that the place is the user's, also when the links change. */
    private scrolledTo: string | undefined;
    /** Where the user has put the splitter; the list below it comes and goes. */
    private bottomSize: SplitterSize = "50%";
    private editorBinding: (() => void) | undefined;
    private boundEditor: LinkEditor | undefined;

    public constructor(props: LinkFilterNavigationPanelProps) {
        const { name } = props.strategy;
        super(props, createPanelElement({
            name: `link-${name}-navigation`,
            direction: "column",
            flex: 1,
            overflow: "hidden",
            width: "100%",
        }));
        this.topPanel = createPanelElement({
            name: `link-${name}-navigation-top`,
            direction: "column",
            flex: 1,
            overflow: "hidden",
            minHeight: 40,
        });
    }

    protected onMount(): void {
        this.topViewAdapter = this.props.strategy.topView(this.props.editor);
        this.topView = this.topViewAdapter.create();
        this.topPanel.append(this.topView.root);
        this.root.append(this.topPanel);
        this.topView.mount();
        this.bindEditorState(this.props.editor);
    }

    protected onUpdate(props: LinkFilterNavigationPanelProps): void {
        if (props.editor !== this.boundEditor) {
            this.topView?.dispose();
            this.topView?.root.remove();
            this.topViewAdapter = props.strategy.topView(props.editor);
            this.topView = this.topViewAdapter.create();
            this.topPanel.append(this.topView.root);
            this.topView.mount();
            this.bindEditorState(props.editor);
        } else {
            this.topViewAdapter?.update();
        }
        this.applyState(this.snapshot(props.editor));
    }

    private bindEditorState(editor: LinkEditor): void {
        this.editorBinding?.();
        this.boundEditor = editor;
        this.editorBinding = this.bind(
            editor.state,
            (state) => ({
                selectedKey: this.props.strategy.selectedKey(state),
                links: state.data.links,
                selectedLinkId: state.selectedLinkId,
                allTags: state.tags,
            }),
            (state) => {
                if (this.boundEditor !== editor) return;
                // The top list (tags / hostnames and their counts) reads the editor state too; without
                // this it kept a deleted link's hostname and count until the panel was re-created.
                this.topViewAdapter?.update();
                this.applyState(state);
            },
        );
    }

    protected onDispose(): void {
        this.gridModel = undefined;
        this.topView?.dispose();
        this.topView = undefined;
        this.topViewAdapter = undefined;
    }

    private snapshot(editor: LinkEditor): NavigationState {
        const state = editor.state.get();
        return {
            selectedKey: this.props.strategy.selectedKey(state),
            links: state.data.links,
            selectedLinkId: state.selectedLinkId,
            allTags: state.tags,
        };
    }

    private readonly applyState = (state: NavigationState): void => {
        const items = state.selectedKey
            ? this.props.strategy.itemsFor(this.props.editor, state.selectedKey)
            : state.links;
        this.syncBottom(items, state.selectedLinkId, state.allTags);
        this.scrollSelected(items, state);
    };

    private syncBottom(items: ILink[], selectedLinkId: string, allTags: string[]): void {
        if (items.length === 0) {
            this.removeBottom();
            return;
        }

        if (!this.linksList) {
            this.splitter = nameElement(this.child(new Splitter({
                size: this.bottomSize,
                defaultSize: "50%",
                resizes: "after",
                min: 40,
                minOther: 40,
                onChange: (size) => { this.bottomSize = size; },
            })), "splitter", `link-${this.props.strategy.name}-bottom-splitter`);
            this.bottomPanel = createPanelElement({
                name: `link-${this.props.strategy.name}-navigation-bottom`,
                direction: "column",
                overflow: "hidden",
                flex: "0 0 50%",
            });
            this.linksList = this.child(new LinksListView(this.linksListProps(items, selectedLinkId, allTags)));
            this.root.append(this.splitter.root, this.bottomPanel);
            this.bottomPanel.append(this.linksList.root);
            this.splitter.mount();
            this.linksList.mount();
            return;
        }

        this.linksList.update(this.linksListProps(items, selectedLinkId, allTags));
    }

    private removeBottom(): void {
        if (this.linksList) {
            this.releaseChild(this.linksList);
            this.linksList = undefined;
        }
        if (this.splitter) {
            this.releaseChild(this.splitter);
            this.splitter = undefined;
        }
        this.bottomPanel?.remove();
        this.bottomPanel = undefined;
        this.gridModel = undefined;
    }

    private linksListProps(items: ILink[], selectedLinkId: string, allTags: string[]): LinksListProps {
        return {
            links: items,
            selectedId: selectedLinkId || undefined,
            onSelect: this.handleSelect,
            onDoubleClick: this.handleSelect,
            allTags,
            onToggleTag: this.handleToggleTag,
            // A row builds its tooltip, with the image, when the mouse is on it.
            imageProxy: this.props.editor.imageProxy,
            onGridModel: (grid) => {
                this.gridModel = grid ?? undefined;
                this.scrolledTo = undefined; // a new list is at its top; `applyState` goes to the link
            },
        };
    }

    private readonly handleSelect = (item: ILink): void => {
        this.props.editor.openLinkFromPanel(item, this.props.strategy.sourceId);
    };

    private readonly handleToggleTag = (item: ILink, tag: string): void => {
        if (!item.id) return;
        this.props.editor.toggleTag(item.id, tag);
    };

    private scrollSelected(items: ILink[], { selectedKey, selectedLinkId }: NavigationState): void {
        const place = selectedLinkId && `${selectedKey}\n${selectedLinkId}`;
        if (place === this.scrolledTo || !this.gridModel) return;
        const row = place ? items.findIndex((item) => (item.id ?? item.href) === selectedLinkId) : -1;
        // A link that isn't in the list yet is gone to when it comes.
        this.scrolledTo = row >= 0 ? place : undefined;
        if (row >= 0) void this.gridModel.scrollToRow(row, "nearest");
    }
}
