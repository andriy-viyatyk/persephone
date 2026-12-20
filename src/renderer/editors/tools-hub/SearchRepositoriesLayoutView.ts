import { createComponentModelDriver } from "../../core/state/model";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { SplitterView } from "../../uikit/Splitter/SplitterView";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { ToolsHubEditor, normalizeRepositoryWidth } from "./ToolsHubEditor";
import { RepositoriesModel } from "./RepositoriesModel";
import { RepositoriesView } from "./RepositoriesView";
import { RepositoryDetailsView } from "./RepositoryDetailsView";
import { SearchHubView } from "./SearchHubView";
import type { ToolsHubStatus } from "./tools-hub-status";
import { showAddRepositoryDialog } from "./AddRepositoryDialog";
import "./SearchRepositoriesLayoutView.css";

export class SearchRepositoriesLayoutView extends VanillaView<{ model: ToolsHubEditor; status: ToolsHubStatus; onToolbarChanged: () => void }> {
    private dialog?: Promise<void>;
    private search?: SearchHubView;

    setFilter(text: string): void {
        this.search?.setFilter(text);
    }

    toolbarActions(): HTMLElement[] {
        return this.search?.toolbarActions() ?? [];
    }

    protected onMount(): void {
        this.root.dataset.type = "search-repositories-layout";
        const driver = createComponentModelDriver({}, RepositoriesModel, {
            sources: [],
            loading: true,
            busy: false,
            open: false,
            url: "",
            branch: "main",
            name: "",
            status: "",
            statusTone: "info",
            error: "",
            cacheRevision: 0,
            refreshErrors: {},
        });
        this.own(() => driver.dispose());
        const repositories = driver.model;
        const editor = this.props.model;
        const select = (key: string | null): void => editor.state.update((s) => {
            s.selectedSourceKey = key;
        });
        const open = (): void => {
            if (this.dialog) return;
            this.dialog = showAddRepositoryDialog(repositories);
            void this.dialog.finally(() => {
                this.dialog = undefined;
            });
        };
        const panel = this.child(new RepositoriesView({
            model: repositories,
            status: this.props.status,
            selected: editor.state.get().selectedSourceKey,
            select,
            open,
        }));
        const splitter = this.child(new SplitterView({
            name: "repositories-splitter",
            orientation: "vertical",
            side: "before",
            min: 180,
            max: 480,
            value: normalizeRepositoryWidth(editor.state.get().repositoryPanelWidth),
            onChange: (width) => editor.state.update((s) => {
                s.repositoryPanelWidth = normalizeRepositoryWidth(width);
            }),
        }));
        const right = createPanelElement({
            direction: "column",
            flex: 1,
            minWidth: 0,
            minHeight: 0,
        });
        const details = this.child(new RepositoryDetailsView({
            model: repositories,
            selected: editor.state.get().selectedSourceKey,
        }));
        const search = this.child(new SearchHubView({
            model: editor,
            status: this.props.status,
            openRepositoryForm: open,
            onToolbarChanged: this.props.onToolbarChanged,
        }));
        this.search = search;
        this.root.append(panel.root, splitter.root, right);
        right.append(details.root, search.root);
        panel.mount();
        splitter.mount();
        details.mount();
        search.mount();
        const render = (): void => {
            const state = editor.state.get();
            const data = repositories.state.get();
            if (!data.loading && !data.error && state.selectedSourceKey && !data.sources.some((source) => source.key === state.selectedSourceKey)) {
                select(null);
                return;
            }
            panel.root.style.setProperty("--repository-panel-width", `${normalizeRepositoryWidth(state.repositoryPanelWidth)}px`);
            panel.update({
                model: repositories,
                status: this.props.status,
                selected: state.selectedSourceKey,
                select,
                open,
            });
            details.update({
                model: repositories,
                selected: state.selectedSourceKey,
            });
            splitter.update({
                name: "repositories-splitter",
                orientation: "vertical",
                side: "before",
                min: 180,
                max: 480,
                value: normalizeRepositoryWidth(state.repositoryPanelWidth),
                onChange: (width) => editor.state.update((s) => {
                    s.repositoryPanelWidth = normalizeRepositoryWidth(width);
                }),
            });
            search.update({
                model: editor,
                status: this.props.status,
                openRepositoryForm: open,
                onToolbarChanged: this.props.onToolbarChanged,
            });
        };
        this.own(editor.state.subscribe(render));
        this.own(repositories.state.subscribe(render));
        driver.mount();
        render();
    }
}
