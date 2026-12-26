import { TGlobalState } from "../../core/state/state";
import type { IDialogViewData } from "../../api/dialogs/dialog-types";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { getDialogView, type DialogViewCtor, type DialogViewProps } from "../../api/dialogs/dialog-view-registry";
import { alertsBarModel } from "../../uikit/Notification/AlertsBar";
import { errMessage } from "../../../shared/utils";
import { t } from "../../../shared/i18n/t";

interface ModelViewSlot {
    readonly root: HTMLElement;
    readonly nativeView: VanillaView<DialogViewProps>;
    readonly nativeCtor: DialogViewCtor;
    /** Its error text may hold the content of a private page. */
    readonly hidden: boolean | undefined;
}

export class ModelViewSlotHost<D extends IDialogViewData, K> extends VanillaView<undefined> {
    private readonly slots = new Map<K, ModelViewSlot>();
    /** Keys whose view failed: their entry is being closed and is not built again. */
    private readonly failed = new Set<K>();

    public constructor(
        private readonly state: TGlobalState<D[]>,
        private readonly keyFor: (data: D) => K,
    ) {
        super(undefined, document.createElement("div"));
        this.root.style.display = "contents";
    }

    protected onMount(): void {
        this.reconcile(this.state.get());
        this.own(this.state.subscribe(() => this.reconcile(this.state.get())));
    }

    protected onDispose(): void {
        const slots = Array.from(this.slots.values());
        this.slots.clear();
        this.disposeSlots(slots);
    }

    private reconcile(dataItems: D[]): void {
        const currentKeys = new Set(dataItems.map((data) => this.keyFor(data)));
        const removed: ModelViewSlot[] = [];

        for (const [key, slot] of this.slots) {
            if (!currentKeys.has(key)) {
                this.slots.delete(key);
                removed.push(slot);
            }
        }
        this.disposeSlots(removed);
        for (const key of this.failed) {
            if (!currentKeys.has(key)) this.failed.delete(key);
        }

        for (const data of dataItems) {
            const key = this.keyFor(data);
            if (this.failed.has(key)) continue;
            try {
                let slot = this.slots.get(key);
                const nativeCtor = getDialogView(data.viewId);

                if (slot && slot.nativeCtor !== nativeCtor) {
                    this.slots.delete(key);
                    this.disposeSlots([slot]);
                    slot = undefined;
                }

                if (!slot) {
                    slot = this.createSlot(data, nativeCtor);
                    this.slots.set(key, slot);
                } else {
                    this.updateSlot(slot, data);
                }
            } catch (error) {
                this.fail(key, data, error);
            }
        }

        this.reorder(dataItems);
    }

    /** One view that throws must not stop the others: remove it, report it, and close its entry. */
    private fail(key: K, data: D, error: unknown): void {
        const slot = this.slots.get(key); // update() failed on a shown view
        if (slot) {
            this.slots.delete(key);
            this.disposeSlots([slot]);
        }
        this.failed.add(key);
        // No console.error: addAlert logs an "error" message once, and not for a hidden one.
        void alertsBarModel.addAlert(
            t("dialogs.failedToShow", { error: errMessage(error) }), "error", false, data.hiddenFromAgents);
        // Later: closing writes the state this reconcile reads, and the caller of showDialog may still set up its
        // model. `onClose`, not `close()`: `canClose` must not keep a dialog that has no view.
        queueMicrotask(() => data.model.onClose?.(undefined));
    }

    private createSlot(
        data: D,
        nativeCtor: DialogViewCtor | undefined,
    ): ModelViewSlot {
        const props: DialogViewProps = {
            model: data.model,
        };
        if (!nativeCtor) {
            throw new Error(
                `No native dialog view registered for "${data.viewId.toString()}".`,
            );
        }
        const nativeView = new nativeCtor(props);
        const root = nativeView.root;
        this.root.append(root);

        const slot: ModelViewSlot = { root, nativeView, nativeCtor, hidden: data.hiddenFromAgents };
        try {
            nativeView.mount();
        } catch (error) {
            try {
                nativeView.dispose();
            } finally {
                root.remove();
            }
            throw error;
        }
        return slot;
    }

    private updateSlot(slot: ModelViewSlot, data: D): void {
        const props: DialogViewProps = {
            model: data.model,
        };
        slot.nativeView.update(props);
    }

    private disposeSlots(slots: ModelViewSlot[]): void {
        for (const slot of slots) {
            try {
                slot.nativeView.dispose();
            } catch (error) {
                // Reported like a throwing state listener, without stopping this pass.
                if (!slot.hidden) setTimeout(() => { throw error; }, 0);
            } finally {
                slot.root.remove();
            }
        }
    }

    private reorder(dataItems: D[]): void {
        let position = 0;
        for (const data of dataItems) {
            const slot = this.slots.get(this.keyFor(data));
            if (!slot) continue; // a failed item must not shift the others: moving a dialog blurs it
            const current = this.root.children[position++];
            if (current !== slot.root) this.root.insertBefore(slot.root, current ?? null);
        }
    }
}
