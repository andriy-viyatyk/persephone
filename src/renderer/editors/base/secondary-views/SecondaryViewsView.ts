import { PanelStack, Splitter, type StackPanel } from "@persephone-ui/core";
import type { EditorModelInstance as EditorModel } from "../EditorModel";
import { createEditorIconElement, subscribeFileIconElements } from "../../../components/icons/icon-elements";
import { createIconElement } from "../../../view/slots";
import { nameElement } from "../../../view/name-element";
import { createPanelElement } from "../../../controls/panel-style";
import { guard } from "../../../core/utils/guard";
import { VanillaView } from "../../../view/vanilla-view";
import type { SecondaryViewsModel } from "../../../api/pages/SecondaryViewsModel";
import { LazySecondaryViewView } from "./LazySecondaryViewView";
import type { SidePanelHeaderHost, SidePanelHeaderParts } from "./SideBarPanelHeaderView";
import { isCompositePanelKey, panelKey } from "../../../api/pages/panel-key";
import { secondaryViewRegistry } from "./secondary-view-registry";
import { sameItems } from "../../../core/utils/utils";

const MIN_WIDTH = 120;

export interface SecondaryViewsProps {
    /** Panel-contributing editors supplied by the owner. */
    views: EditorModel[];
    /** Reactive layout state. The view binds `width` and `activePanel` itself. */
    nav: SecondaryViewsModel;
    /** Activate a panel, running the owner's side effects (panelExpanded, onPanelExpanded). */
    onActivatePanel: (panelId: string) => void;
    /** The user has given the side panels another width. */
    onResizeWidth: (width: number) => void;
}

interface RenderedPanel {
    model: EditorModel;
    panelId: string;
    key: string;
}

interface PanelRecord {
    key: string;
    model: EditorModel;
    panelId: string;
    iconElement?: Node;
    /** What the panel's view wants in the header; before it has loaded, the header has only its icon. */
    header?: SidePanelHeaderParts;
    readonly headerHost: SidePanelHeaderHost;
    readonly lazyView: LazySecondaryViewView;
}

/** Native controlled host for the secondary-view stack and splitter. */
export class SecondaryViewsView extends VanillaView<SecondaryViewsProps> {
    private readonly records = new Map<string, PanelRecord>();
    /** The sidebar itself. `isFocusInSidebar` knows it by its name. */
    private readonly container = createPanelElement({ name: "secondary-views-container", direction: "column" });
    private readonly stack = nameElement(new PanelStack({ onChange: (key) => this.props.onActivatePanel(key) }), "collapsible-panel-stack", "secondary-views-stack");
    private readonly splitter: Splitter;
    /** While the panels' views are updated together, their headers are shown once at the end. */
    private isUpdatingViews = false;
    private iconUnsubscribe: (() => void) | undefined;
    private widthBinding: (() => void) | undefined;
    private activePanelBinding: (() => void) | undefined;
    private boundNav: SecondaryViewsModel | undefined;
    private lastViews: EditorModel[] | undefined;

    public constructor(props: SecondaryViewsProps) {
        super(props, document.createElement("div"));
        this.root.style.display = "contents";
        const { width } = props.nav.state.get();
        this.container.style.flex = `0 0 ${width}px`; // until the splitter is seen
        this.splitter = nameElement(new Splitter({
            size: width,
            min: MIN_WIDTH,
            minOther: MIN_WIDTH,
            onChange: (size) => this.props.onResizeWidth(Number(size)),
        }), "splitter", "secondary-views-splitter");
    }

    protected onMount(): void {
        this.container.append(this.stack.root);
        this.root.append(this.container, this.splitter.root);
        this.own(() => this.clearRecords());
        this.iconUnsubscribe = subscribeFileIconElements(() => this.reconcile());
        this.own(() => {
            this.iconUnsubscribe?.();
            this.iconUnsubscribe = undefined;
        });
        this.child(this.stack).mount();
        this.child(this.splitter).mount();
        this.lastViews = this.props.views;
        this.reconcile();
        this.bindNav(this.props.nav);
    }

    protected onUpdate(props: SecondaryViewsProps): void {
        const viewsChanged = !sameItems(this.lastViews, props.views);
        if (viewsChanged) {
            this.lastViews = props.views;
        }
        // A panel-contributing model can change its OWN `secondaryView` list while the
        // models list stays identical — Explorer and its attached panel editors all do this.
        // Guarding reconcile on the
        // model list alone therefore dropped those panels: the state was written (and
        // persisted) but nothing rendered until a later mount saw them already present,
        // which is why the toggles only appeared to work on a restored page.
        if (viewsChanged || this.renderedPanelsChanged()) {
            this.reconcile();
        }
        if (props.nav !== this.boundNav) {
            this.releaseNav();
            this.bindNav(props.nav);
        }
    }

    /** Whether the panels `getRenderedPanels()` now yields differ from the ones
     *  `records` holds — i.e. a model's panel-id list changed under a stable model list.
     *  Compared by composite panel key, the same identity `reconcile()` diffs on. */
    private renderedPanelsChanged(): boolean {
        const rendered = this.getRenderedPanels();
        if (rendered.length !== this.records.size) return true;
        return rendered.some((panel) => !this.records.has(panel.key));
    }

    protected onDispose(): void {
        this.records.clear();
    }

    private reconcile(): void {
        const rendered = this.getRenderedPanels();
        const renderedKeys = new Set(rendered.map((panel) => panel.key));

        for (const [key, record] of this.records) {
            if (renderedKeys.has(key)) continue;
            this.records.delete(key);
            this.disposeRecord(record);
        }

        for (const panel of rendered) {
            const existing = this.records.get(panel.key);
            if (existing) {
                existing.model = panel.model;
                existing.panelId = panel.panelId;
                existing.iconElement = this.iconOf(panel);
            } else this.records.set(panel.key, this.createRecord(panel));
        }
        this.syncPanels();
    }

    /** Tells every panel whether it is the open one, and shows them. */
    private readonly syncPanels = (): void => {
        const rendered = this.getRenderedPanels().filter((panel) => this.records.has(panel.key));
        const activeKey = this.resolveActiveKey(rendered);
        this.isUpdatingViews = true;
        try {
            for (const { key } of rendered) {
                const record = this.records.get(key);
                record?.lazyView.update(this.lazyViewProps(record, key === activeKey));
            }
        } finally {
            this.isUpdatingViews = false;
        }
        this.showPanels(rendered, activeKey);
    };

    private showPanels(rendered = this.getRenderedPanels(), activeKey = this.resolveActiveKey(rendered)): void {
        const records = rendered.map(({ key }) => this.records.get(key)).filter((record) => record !== undefined);
        this.stack.update({ panels: records.map((record) => this.toPanel(record)), value: activeKey });
        records.forEach((record, index) => {
            const element = this.stack.root.children[index] as HTMLElement;
            element.dataset.type = "collapsible-panel";
            element.dataset.name = record.panelId;
        });
    }

    private toPanel({ key, header, iconElement, lazyView }: PanelRecord): StackPanel {
        return {
            value: key,
            label: header?.title ?? "",
            tooltip: header?.tooltip,
            icon: header?.icon ?? (iconElement instanceof Element ? iconElement : undefined),
            actions: header?.actions,
            content: lazyView.root,
        };
    }

    private getRenderedPanels(): RenderedPanel[] {
        return this.props.views.flatMap((model) => {
            const panelIds = (model.state.get() as { secondaryView?: string[] }).secondaryView;
            if (!panelIds?.length) return [];
            return panelIds
                .filter((panelId) => secondaryViewRegistry.has(panelId))
                .map((panelId) => ({
                    model,
                    panelId,
                    key: panelKey(model.id, panelId),
                }));
        });
    }

    private resolveActiveKey(rendered: RenderedPanel[]): string {
        const activePanel = this.props.nav.state.get().activePanel;
        if (isCompositePanelKey(activePanel)) return activePanel;
        return rendered.find((panel) => panel.panelId === activePanel)?.key ?? activePanel;
    }

    private createRecord(panel: RenderedPanel): PanelRecord {
        const headerHost: SidePanelHeaderHost = {
            show: (parts) => {
                record.header = parts;
                if (!this.isUpdatingViews && this.records.get(record.key) === record) this.showPanels();
            },
        };
        const iconElement = this.iconOf(panel);
        const { key, model, panelId } = panel;
        const lazyView = new LazySecondaryViewView({ model, panelId, headerHost, iconElement, expanded: false });
        const record: PanelRecord = { key, model, panelId, iconElement, headerHost, lazyView };
        lazyView.mount();
        return record;
    }

    private lazyViewProps(record: PanelRecord, expanded: boolean) {
        const { model, panelId, headerHost, iconElement } = record;
        return { model, panelId, headerHost, iconElement, expanded };
    }

    private iconOf(panel: RenderedPanel): Node | undefined {
        const override = secondaryViewRegistry.get(panel.panelId)?.icon;
        if (override !== undefined) return createIconElement(override);
        const editorIcon = createEditorIconElement({
            noLanguage: panel.model.noLanguage,
            getIconElement: panel.model.getIconElement,
            language: panel.model.language,
            title: panel.model.displayTitle,
        });
        return editorIcon?.kind === "element" ? editorIcon.element : undefined;
    }

    private bindNav(nav: SecondaryViewsModel): void {
        this.boundNav = nav;
        this.widthBinding = this.bind(nav.state, (state) => state.width, this.applyWidth);
        this.activePanelBinding = this.bind(nav.state, (state) => state.activePanel, this.syncPanels);
    }

    private releaseNav(): void {
        this.widthBinding?.();
        this.activePanelBinding?.();
        this.widthBinding = undefined;
        this.activePanelBinding = undefined;
        this.boundNav = undefined;
    }

    private readonly applyWidth = (width: number): void => {
        if (width !== this.splitter.size) this.splitter.update({ size: width });
    };

    private clearRecords(): void {
        const records = [...this.records.values()];
        this.records.clear();
        for (const record of records) this.disposeRecord(record);
    }

    private disposeRecord({ lazyView }: PanelRecord): void {
        void guard("Failed to dispose secondary view", () => {
            try {
                lazyView.dispose();
            } finally {
                lazyView.root.remove();
            }
        });
    }
}
