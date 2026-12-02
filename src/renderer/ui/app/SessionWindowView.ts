import { pages } from "../../api/pages";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { PageTabsView } from "../tabs/PageTabsView";
import { PagesView } from "./PagesView";
import "./SessionWindow.css";

/** Shell of a browser-session window: the page area with a tab strip shown only when a second page appears. */
export class SessionWindowView extends VanillaView<object> {
    private readonly pageTabs: PageTabsView;
    private readonly pagesView: PagesView;

    public constructor(props: object) {
        super(props);
        this.root.className = "session-window";
        this.root.dataset.name = "session-window";
        this.pageTabs = this.child(new PageTabsView({}));
        this.pagesView = this.child(new PagesView({}));
    }

    protected onMount(): void {
        const tabs = document.createElement("div");
        tabs.className = "session-window-tabs";
        tabs.dataset.name = "session-window-tabs";
        tabs.append(this.pageTabs.root);
        const content = document.createElement("div");
        content.className = "session-window-content";
        const pagesContainer = document.createElement("div");
        pagesContainer.className = "pages-container";
        pagesContainer.dataset.name = "pages-container";
        pagesContainer.append(this.pagesView.root);
        content.append(pagesContainer);
        this.root.append(tabs, content);

        this.pageTabs.mount();
        this.pagesView.mount();
        this.bind(pages.state, (state) => state.pages.length <= 1, (single) => {
            this.root.toggleAttribute("data-session-single", single);
        });
    }
}
