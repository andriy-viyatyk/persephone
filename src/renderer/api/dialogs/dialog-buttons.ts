import { t } from "../../../shared/i18n/t";

export const DialogButton = {
    delete: "Delete",
    save: "Save",
    dontSave: "Don't Save",
    cancel: "Cancel",
    overwrite: "Overwrite",
    reload: "Reload",
    compare: "Compare",
    saveAsUtf8: "Save as UTF-8",
    yes: "Yes",
    no: "No",
    ok: "OK",
    move: "Move",
    copy: "Copy",
    create: "Create",
    rename: "Rename",
    clear: "Clear",
    reset: "Reset",
    remove: "Remove",
    add: "Add",
    commit: "Commit",
    commitAndPush: "Commit & Push",
    moveToRecycleBin: "Move to Recycle Bin",
    moveToTrash: "Move to Trash",
    deletePermanently: "Delete permanently",
} as const;

export interface DialogButtonDefinition {
    id: string;
    label: string;
    /** It deletes or replaces something. Needed only for a button of one's own; the built-in ones are known. */
    danger?: boolean;
}

const HARMLESS_BUTTONS = new Set<string>([DialogButton.cancel, DialogButton.no]);

const DANGER_BUTTONS = new Set<string>([
    DialogButton.delete, DialogButton.deletePermanently, DialogButton.moveToRecycleBin, DialogButton.moveToTrash,
    DialogButton.overwrite, DialogButton.clear, DialogButton.reset,
]);

/**
 * The colour of a button in a dialog with free buttons. The main action is the first one that isn't "Cancel" or "No";
 * callers put it first and "Cancel" last, as Windows does. What deletes is red wherever it stands.
 */
export function dialogButtonVariant(
    button: DialogButtonDefinition, buttons: readonly DialogButtonDefinition[],
): "primary" | "danger" | undefined {
    if (button.danger || DANGER_BUTTONS.has(button.id)) return "danger";
    return buttons.find(({ id }) => !HARMLESS_BUTTONS.has(id)) === button ? "primary" : undefined;
}

const BUILT_IN_LABEL_KEYS: Record<string, Parameters<typeof t>[0]> = {
    [DialogButton.delete]: "dialogs.buttonDelete",
    [DialogButton.save]: "dialogs.buttonSave",
    [DialogButton.dontSave]: "dialogs.buttonDontSave",
    [DialogButton.cancel]: "dialogs.buttonCancel",
    [DialogButton.overwrite]: "dialogs.buttonOverwrite",
    [DialogButton.reload]: "dialogs.buttonReload",
    [DialogButton.compare]: "dialogs.buttonCompare",
    [DialogButton.saveAsUtf8]: "dialogs.buttonSaveAsUtf8",
    [DialogButton.yes]: "dialogs.buttonYes",
    [DialogButton.no]: "dialogs.buttonNo",
    [DialogButton.ok]: "dialogs.buttonOk",
    [DialogButton.move]: "dialogs.buttonMove",
    [DialogButton.copy]: "dialogs.buttonCopy",
    [DialogButton.create]: "dialogs.buttonCreate",
    [DialogButton.rename]: "dialogs.buttonRename",
    [DialogButton.clear]: "dialogs.buttonClear",
    [DialogButton.reset]: "dialogs.buttonReset",
    [DialogButton.remove]: "dialogs.buttonRemove",
    [DialogButton.add]: "dialogs.buttonAdd",
    [DialogButton.commit]: "dialogs.buttonCommit",
    [DialogButton.commitAndPush]: "dialogs.buttonCommitAndPush",
    [DialogButton.moveToRecycleBin]: "menus.moveToRecycleBin",
    [DialogButton.moveToTrash]: "menus.moveToTrash",
    [DialogButton.deletePermanently]: "menus.deletePermanently",
};

export function dialogButtonLabel(button: DialogButtonDefinition): string {
    const key = BUILT_IN_LABEL_KEYS[button.id];
    return key && button.label === button.id ? t(key) : button.label;
}

export function builtInDialogButtonLabel(id: string): string | undefined {
    const key = BUILT_IN_LABEL_KEYS[id];
    return key ? t(key) : undefined;
}

export function dialogButton(id: string): DialogButtonDefinition {
    return { id, label: id };
}

export type DialogButtonInput = string | DialogButtonDefinition;

export function normalizeDialogButton(button: DialogButtonInput): DialogButtonDefinition {
    return typeof button === "string" ? dialogButton(button) : button;
}
