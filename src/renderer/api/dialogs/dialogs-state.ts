import { Subscription } from "../../core/state/events";
import { TGlobalState } from "../../core/state/state";
import { isFocusInKeyboardPopover, isFocusInSidebar } from "../../core/utils/focus-utils";
import type { TDialogModel } from "../../core/state/model";
import { isHiddenFromAgents } from "./agent-visibility";
import type { IDialogViewData, IPopperViewData, TPopperModel } from "./dialog-types";

export const dialogsState = new TGlobalState<IDialogViewData[]>([]);

export const popperState = new TGlobalState<IPopperViewData[]>([]);

export const onDialogClosed = new Subscription<void>();

/** A modal dialog is open: page and window shortcuts and page autofocus stand down. */
export function isModalOpen(): boolean { return dialogsState.get().length > 0; }

/** A modal, or a popover that keeps it, owns the keyboard: a page the user just switched to must not take it either. */
export function isKeyboardHeldByOverlay(): boolean { return isModalOpen() || isFocusInKeyboardPopover(); }

/** The one rule for editor autofocus: not while an overlay or the sidebar owns the keyboard. */
export function isPageAutoFocusBlocked(): boolean { return isKeyboardHeldByOverlay() || isFocusInSidebar(); }

// The state type `any` is load-bearing: model classes are invariant in it (see `IDialogViewData`).
/* eslint-disable @typescript-eslint/no-explicit-any */
/** `R` is read from the model. A dialog can always be dismissed, so the result may be `undefined`. */
type DialogRequest<R> = Omit<IDialogViewData, "model"> & { model: TDialogModel<any, R> };
type PopperRequest<R> = Omit<IPopperViewData, "model"> & { model: TPopperModel<any, R> };

/* eslint-enable @typescript-eslint/no-explicit-any */

/** The one end of a dialog or popper: the first close wins, the view goes, the model is disposed, the promise settles. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function settleOnClose<R>(model: TDialogModel<any, R>, remove: () => void): Promise<R | undefined> {
    return new Promise((resolve) => {
        let settled = false;
        model.onClose = (value) => {
            if (settled) return;
            settled = true;
            try {
                remove();
            } finally {
                try {
                    model.dispose();
                } finally {
                    resolve(value);
                }
            }
        };
    });
}

export async function showDialog<R>(data: DialogRequest<R>): Promise<R | undefined> {
    data.internalId = crypto.randomUUID();
    data.hiddenFromAgents = isHiddenFromAgents(data.raiser);
    const result = settleOnClose(data.model, () => {
        dialogsState.set((items) => items.filter((item) => item !== data));
        onDialogClosed.send(undefined);
    });
    data.model.result = result;
    dialogsState.set((items) => [...items, data]);
    return result;
}

export async function showPopper<R>(data: PopperRequest<R>): Promise<R | undefined> {
    const result = settleOnClose(data.model, () => {
        const poppers = popperState.get();
        if (poppers.includes(data)) popperState.set(poppers.filter((popper) => popper !== data));
    });
    data.model.result = result;
    data.hiddenFromAgents = isHiddenFromAgents(data.raiser);
    popperState.set((items) => [...items, data]);
    return result;
}

export const closePopper = (viewId: symbol) => {
    const currentPopper = popperState.get().find((popper) => popper.viewId === viewId);
    if (currentPopper) currentPopper.model.close(currentPopper);
};

export const visiblePoppers = () => popperState.get();
