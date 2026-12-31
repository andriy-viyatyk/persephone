import { createPanelElement } from "../../../uikit/Panel/panel-style";
import { Select, type ListItem, type SelectProps } from "@persephone-ui/core";
import { nameElement } from "../../../uikit/shared/name-element";
import { VanillaView } from "../../../uikit/shared/vanilla-view";
import type { SelectEntry } from "../logTypes";
import type { LogViewEditor } from "../LogViewEditor";
import type { EntryUpdater } from "../LogEntryContent";
import { ButtonsPanelView } from "./ButtonsPanel";
import { DialogButton } from "../../../api/dialogs/dialog-buttons";
import { DialogContainerView } from "./DialogContainer";
import { DialogHeaderView } from "./DialogHeader";

export interface SelectDialogViewProps { entry: SelectEntry; updateEntry: EntryUpdater<SelectEntry>; model: LogViewEditor; }
const DEFAULT_BUTTONS = [DialogButton.ok];

export class SelectDialogView extends VanillaView<SelectDialogViewProps> {
    private readonly header: DialogHeaderView;
    private readonly controlPanel = createPanelElement({ name: "log-select-control", paddingX: "md", paddingY: "sm" });
    private readonly dialogPanel = createPanelElement({ name: "log-select-dialog", direction: "column", minWidth: 200 });
    private readonly select: Select;
    private readonly buttons: ButtonsPanelView;
    private readonly container: DialogContainerView;

    public constructor(props: SelectDialogViewProps) {
        super(props, document.createElement("div"));
        this.root.style.display = "contents";
        this.header = new DialogHeaderView({ title: props.entry.title });
        this.select = nameElement(new Select(this.selectProps(props)), "select", "log-select");
        this.buttons = new ButtonsPanelView({ buttons: props.entry.buttons ?? DEFAULT_BUTTONS, onClickButton: this.handleClick });
        this.controlPanel.append(this.select.root);
        this.dialogPanel.append(this.header.root, this.controlPanel, this.buttons.root);
        this.container = this.child(new DialogContainerView({ resolved: props.entry.button !== undefined, children: [this.dialogPanel], ownedChildren: [this.header, this.select, this.buttons] }));
    }

    protected onMount(): void { this.updateChildren(this.props); this.container.mount(); this.root.append(this.container.root); }
    protected onUpdate(props: SelectDialogViewProps): void { this.updateChildren(props); }

    private updateChildren(props: SelectDialogViewProps): void {
        this.header.update({ title: props.entry.title });
        this.select.update(this.selectProps(props));
        this.buttons.update({ buttons: props.entry.buttons ?? DEFAULT_BUTTONS, builtInDefaults: props.entry.buttons === undefined, button: props.entry.button, requirementNotMet: !props.entry.selected, onClickButton: this.handleClick });
        this.container.update({ resolved: props.entry.button !== undefined, children: [this.dialogPanel], ownedChildren: [this.header, this.select, this.buttons] });
    }

    private selectProps(props: SelectDialogViewProps): SelectProps<ListItem> {
        const items = props.entry.items.map((label) => ({ value: label, label }));
        return { items, value: props.entry.selected ?? null, label: typeof props.entry.title === "string" ? props.entry.title : undefined, onChange: this.handleSelect, placeholder: props.entry.placeholder, disabled: props.entry.button !== undefined };
    }

    private readonly handleSelect = (value: ListItem["value"] | null): void => { this.props.updateEntry((draft) => { draft.selected = String(value); }); };
    private readonly handleClick = (id: string, label: string): void => { this.props.model.resolveDialog(this.props.entry.id, id, label); };
}
