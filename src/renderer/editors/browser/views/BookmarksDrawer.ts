import color from "../../../theme/color";
import { createPanelElement } from "../../../uikit/Panel/panel-style";
import { VanillaView } from "../../../uikit/shared/vanilla-view";
import { Splitter } from "@persephone-ui/core";
import { nameElement } from "../../../uikit/shared/name-element";
import { LinkActionView, LinkBreadcrumbView, LinkFooterView } from "../../link-editor/LinkToolbarViews";
import { LinkBodyView } from "../../link-editor/LinkBody";
import { BrowserBookmarks } from "../BrowserBookmarks";
import { BrowserSecondaryViewsView } from "./BrowserSecondaryViews";
import "../../../uikit/Panel/Panel.css";

export interface BookmarksDrawerProps {
    open: boolean;
    bookmarks: BrowserBookmarks;
    width: number;
    onChangeWidth: (width: number) => void;
    onClose: () => void;
}

export class BookmarksDrawerView extends VanillaView<BookmarksDrawerProps> {
    private readonly panel: HTMLDivElement;
    private readonly splitter: Splitter;
    private readonly breadcrumb: LinkBreadcrumbView;
    private readonly actions: LinkActionView;
    private readonly secondary: BrowserSecondaryViewsView;
    private readonly body: LinkBodyView;
    private readonly footer: LinkFooterView;
    private readonly backdrop: HTMLDivElement;
    private hasFocusedOpen = false;

    public constructor(props: BookmarksDrawerProps) {
        const root = createPanelElement({ name: "bookmarks-drawer-root", position: "absolute", top: 0, right: 0, bottom: 0, left: 0, zIndex: 6, direction: "row" });
        super(props, root);
        const backdrop = document.createElement("div"); backdrop.dataset.bookmarksBackdrop = ""; backdrop.style.flex = "1 1 auto"; backdrop.style.backgroundColor = color.background.backdrop; backdrop.style.borderRadius = "var(--pk-radius-panel)"; this.backdrop = backdrop;
        this.splitter = nameElement(this.child(new Splitter({ size: props.width, resizes: "after", min: 240, minOther: 60, onChange: (size) => this.props.onChangeWidth(Number(size)) })), "splitter", "bookmarks-splitter");
        this.splitter.root.style.background = "none"; // the edge of the panel is its line
        this.panel = createPanelElement({ name: "bookmarks-panel", surface: true, direction: "column", height: "100%", flex: `0 0 ${props.width}px` });
        const toolbar = createPanelElement({ name: "bookmarks-toolbar", direction: "row", align: "center", gap: "xs", paddingX: "md", paddingY: "xs", borderBottom: true, shrink: false, minHeight: 32 });
        const editorHost = createPanelElement({ name: "bookmarks-editor-host", direction: "row", flex: true, overflow: "hidden" });
        const content = createPanelElement({ surface: true, flex: true });
        const footer = createPanelElement({ name: "bookmarks-footer", direction: "row", align: "center", gap: "xs", paddingX: "md", paddingY: "xs", borderTop: true, shrink: false, minHeight: 22 });
        this.breadcrumb = this.child(new LinkBreadcrumbView({ model: props.bookmarks.linkEditor })); this.actions = this.child(new LinkActionView({ model: props.bookmarks.linkEditor })); this.secondary = this.child(new BrowserSecondaryViewsView({ host: props.bookmarks.panelHost })); this.body = this.child(new LinkBodyView({ model: props.bookmarks.linkEditor })); this.footer = this.child(new LinkFooterView({ model: props.bookmarks.linkEditor }));
        toolbar.append(this.breadcrumb.root, createPanelElement({ flex: true }), this.actions.root); content.append(this.body.root); editorHost.append(this.secondary.root, content); footer.append(this.footer.root); this.panel.append(toolbar, editorHost, footer); root.append(backdrop, this.splitter.root, this.panel);
    }
    protected onMount(): void { this.listen(this.root, "keydown", (event) => { if (event.key === "Escape") this.props.onClose(); }); this.listen(this.backdrop, "click", this.props.onClose); this.splitter.mount(); this.breadcrumb.mount(); this.actions.mount(); this.secondary.mount(); this.body.mount(); this.footer.mount(); this.sync(this.props); }
    protected onUpdate(props: BookmarksDrawerProps): void { this.sync(props); }
    private sync(props: BookmarksDrawerProps): void { if (props.width > 0 && props.width !== this.splitter.size) this.splitter.update({ size: props.width }); const shouldFocus = props.open && !this.hasFocusedOpen; if (props.open) this.hasFocusedOpen = true; if (!props.open) this.hasFocusedOpen = false; if (props.open && props.width === 0) props.onChangeWidth(Math.round(this.root.offsetWidth * 0.6)); if (shouldFocus) this.panel.focus(); }
}
