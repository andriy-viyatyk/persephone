import { DialogFrameView, type DialogFrameButton } from "../../uikit/Dialog/DialogFrameView";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { MonacoEditorHostView } from "../../editors/shared/MonacoEditorHostView";
import type { MonacoEditorHostProps } from "../../editors/shared/MonacoEditorHostView";
import type { DialogViewProps } from "../../api/dialogs/dialog-view-registry";
import type {
    TextDialogModel,
} from "../../api/dialogs/TextDialog";
import { dialogButtonLabel, dialogButtonVariant, type DialogButtonDefinition } from "../../api/dialogs/dialog-buttons";

type TextModel = TextDialogModel;

function frameButtons(model: TextModel): DialogFrameButton[] {
    return ((model.state.get().buttons ?? []) as DialogButtonDefinition[]).map((button, _index, buttons) => ({
        id: button.id,
        label: dialogButtonLabel(button),
        variant: dialogButtonVariant(button, buttons),
        onClick: () => {
            void model.close({ text: model.editorText, button: button.id, buttonLabel: dialogButtonLabel(button) });
        },
    }));
}

export class TextDialogView extends VanillaView<DialogViewProps> {
    private readonly model: TextModel;
    private readonly frame: DialogFrameView;
    private readonly editorHost: HTMLDivElement;
    private editorView: MonacoEditorHostView | undefined;

    public constructor(props: DialogViewProps) {
        const model = props.model as TextModel;
        const state = model.state.get();
        const editorHost = document.createElement("div");
        editorHost.dataset.part = "editor";
        editorHost.style.width = "100%";
        editorHost.style.height = "100%";
        editorHost.style.minHeight = "0";
        const frame = new DialogFrameView({
            name: "text-dialog",
            title: state.title || "",
            width: state.width || 600,
            height: state.height || 400,
            flush: true,
            body: createPanelElement({ flex: true, overflow: "hidden" }, [editorHost]),
            buttons: frameButtons(model),
            onCancel: () => { void model.close(undefined); },
            // Monaco loads late: the shell holds the keyboard until the editor takes it.
            initialFocus: () => undefined,
        });

        super(props, frame.root);
        this.model = model;
        this.frame = this.child(frame);
        this.editorHost = editorHost;
    }

    protected onMount(): void {
        this.frame.mount();
        const editorView = this.child(new MonacoEditorHostView(this.editorProps()));
        this.editorView = editorView;
        this.editorHost.append(editorView.root);
        editorView.mount();
        this.bind(this.model.state, (state) => state.title ?? "", (title) => {
            this.frame.setTitle(title);
        });
        this.bind(this.model.state, (state) => JSON.stringify({
            text: state.text ?? "",
            readOnly: state.readOnly ?? true,
            options: state.options,
        }), () => this.syncEditor());
        this.bind(this.model.state, (state) => state.buttons, () => {
            this.frame.setButtons(frameButtons(this.model));
        });
    }

    private editorProps(): MonacoEditorHostProps {
        const state = this.model.state.get();
        const options = state.options;
        return {
            initialValue: state.text || "",
            language: options?.language || "plaintext",
            onChange: state.readOnly ? undefined : this.model.handleEditorChange,
            options: {
                automaticLayout: true,
                readOnly: state.readOnly ?? true,
                wordWrap: options?.wordWrap || "on",
                minimap: { enabled: options?.minimap ?? false },
                lineNumbers: options?.lineNumbers || "off",
                scrollBeyondLastLine: false,
                renderLineHighlight: state.readOnly ? "none" : "line",
                domReadOnly: state.readOnly ?? true,
            },
            onMount: (host) => { if (!this.frame.isCovered) host.getEditor().focus(); },
        };
    }

    private syncEditor(): void {
        this.editorView?.update(this.editorProps());
        this.editorView?.setValue(this.model.state.get().text || "");
    }
}
