import type { TextFileEditorModelState, TextFileModel } from "../content-host/TextFileModel";
import { pages } from "../../api/pages";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { createTextElement } from "../../uikit/Text/text-style";
import { EditorToolbarView } from "../base/EditorToolbarView";
import { IconButtonView } from "../../uikit/IconButton/IconButtonView";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { MonacoDiffEditorHostView } from "../shared/MonacoDiffEditorHostView";
import { t } from "../../../shared/i18n/t";
import { documentKind, type DocumentKind } from "../content-host/document-state";

export interface CompareEditorProps {
    model: TextFileModel;
    groupedModel: TextFileModel;
    /** The left page's id — needed to exit compare mode on the pair. CK10. */
    leftPageId: string;
}

const selectLabel = (s: TextFileEditorModelState) => s.filePath || s.title;
const selectLanguage = (s: TextFileEditorModelState) => s.language;
const selectDocument = (s: TextFileEditorModelState) => ({ content: s.content, password: s.password });

function hostProps(locked: boolean) {
    return { options: { readOnly: locked, renderSideBySide: true, automaticLayout: true } };
}

export class CompareEditor extends VanillaView<CompareEditorProps> {
    private model: TextFileModel;
    private groupedModel: TextFileModel;
    private leftPageId: string;
    private unbind: Array<() => void> = [];
    private rightKind: DocumentKind = "plain";

    private readonly leftLabel: HTMLSpanElement;
    private readonly rightLabel: HTMLSpanElement;
    private readonly toolbar: EditorToolbarView;
    private readonly exitButton: IconButtonView;
    private readonly diffHost: MonacoDiffEditorHostView;

    public constructor(props: CompareEditorProps) {
        super(
            props,
            createPanelElement({
                name: "compare-root",
                surface: true,
                direction: "column",
                flex: true,
                overflow: "hidden",
            }),
        );
        this.model = props.model;
        this.groupedModel = props.groupedModel;
        this.leftPageId = props.leftPageId;

        const initialLeftLabel = selectLabel(props.model.state.get());
        const initialRightLabel = selectLabel(props.groupedModel.state.get());
        this.leftLabel = createTextElement(initialLeftLabel, { truncate: true, color: "light" });
        this.leftLabel.dir = "rtl";
        this.leftLabel.title = initialLeftLabel;
        this.rightLabel = createTextElement(initialRightLabel, { truncate: true, color: "light" });
        this.rightLabel.dir = "rtl";
        this.rightLabel.title = initialRightLabel;

        this.exitButton = this.child(new IconButtonView({
            name: "compare-exit",
            size: "small",
            title: t("git.exitCompareMode"),
            icon: "compare",
            onClick: () => pages.layout.exitCompareMode(this.leftPageId),
        }));
        this.diffHost = this.child(new MonacoDiffEditorHostView({
            ...hostProps(false),
            initialOriginal: props.model.state.get().content,
            initialModified: props.groupedModel.state.get().content,
            language: props.model.state.get().language,
        }));

        const leftPanel = createPanelElement(
            { flex: "1 1 0", minWidth: 0, overflow: "hidden", justify: "end" },
            [this.leftLabel],
        );
        const rightPanel = createPanelElement({ flex: "1 1 0", minWidth: 0, overflow: "hidden" }, [this.rightLabel]);
        const separator = createTextElement("→", { size: "xl", color: "light" });
        this.toolbar = this.child(new EditorToolbarView({
            name: "compare-toolbar",
            borderBottom: true,
            children: [leftPanel, separator, rightPanel, this.exitButton.root],
        }));
        this.root.append(this.toolbar.root, this.diffHost.root);
    }

    protected onMount(): void {
        this.toolbar.mount();
        this.exitButton.mount();
        this.diffHost.mount();
        this.bindModels(this.model, this.groupedModel);
        this.diffHost.listenToModifiedContent(() => {
            const newValue = this.diffHost.getEditor().getModifiedEditor().getValue();
            this.groupedModel.changeContent(newValue, true);
        });
        this.own(() => this.unbindModels());
    }

    protected onUpdate(props: CompareEditorProps): void {
        const modelChanged = this.model !== props.model || this.groupedModel !== props.groupedModel;
        this.leftPageId = props.leftPageId;
        if (!modelChanged) return;
        this.bindModels(props.model, props.groupedModel);
    }

    private bindModels(model: TextFileModel, groupedModel: TextFileModel): void {
        this.unbindModels();
        this.model = model;
        this.groupedModel = groupedModel;

        this.syncTexts(true);
        this.applyLeftLabel(selectLabel(model.state.get()));
        this.applyRightLabel(selectLabel(groupedModel.state.get()));
        this.applyLanguage(selectLanguage(model.state.get()));

        this.unbind = [
            this.ownSubscription(model.state.subscribe(() => this.syncTexts(false), selectDocument)),
            this.ownSubscription(groupedModel.state.subscribe(() => this.syncTexts(false), selectDocument)),
            this.ownSubscription(model.state.subscribe((label) => this.applyLeftLabel(label), selectLabel)),
            this.ownSubscription(groupedModel.state.subscribe((label) => this.applyRightLabel(label), selectLabel)),
            this.ownSubscription(model.state.subscribe((language) => this.applyLanguage(language), selectLanguage)),
        ];
    }

    private unbindModels(): void {
        this.unbind.forEach((unsubscribe) => unsubscribe());
        this.unbind = [];
    }

    /** A locked right side is read-only. A change of kind (locked, unlocked, plain) replaces the text: undo must
     *  not bring plain text back into a locked document. */
    private syncTexts(replace: boolean): void {
        const left = this.model.state.get();
        const right = this.groupedModel.state.get();
        const kind = documentKind(right.content, right.password);
        if (replace || kind !== this.rightKind) {
            this.rightKind = kind;
            this.diffHost.update(hostProps(kind === "locked"));
            this.diffHost.resetDiffValues(left.content, right.content);
        } else {
            this.diffHost.setDiffValues(left.content, right.content);
        }
    }

    private applyLeftLabel(label: string): void {
        this.updateLabel(this.leftLabel, label);
    }

    private applyRightLabel(label: string): void {
        this.updateLabel(this.rightLabel, label);
    }

    private applyLanguage(language: string | undefined): void {
        if (language) this.diffHost.setLanguage(language);
    }

    private updateLabel(element: HTMLSpanElement, label: string): void {
        element.textContent = label;
        element.title = label;
    }
}
