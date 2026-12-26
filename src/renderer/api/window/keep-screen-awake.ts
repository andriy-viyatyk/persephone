import { TGlobalState } from "../../core/state/state";
import { api } from "../../../ipc/renderer/api";
import rendererEvents from "../../../ipc/renderer/renderer-events";
import { app } from "../app";
import { errMessage } from "../../../shared/utils";

export interface KeepScreenAwakeState {
    active: boolean;
    pending: boolean;
}

class KeepScreenAwakeModel {
    readonly state = new TGlobalState<KeepScreenAwakeState>({ active: false, pending: false });
    private initialized = false;
    private eventGeneration = 0;

    init(): void {
        if (this.initialized) return;
        this.initialized = true;

        rendererEvents.eKeepScreenAwakeChanged.subscribe((status) => {
            this.eventGeneration++;
            this.apply(status.active);
        });

        const generation = this.eventGeneration;
        void api.getKeepScreenAwake().then((status) => {
            if (generation === this.eventGeneration) this.apply(status.active);
        }).catch((error: unknown) => {
            void app.ui.notify(errMessage(error, "Could not read Keep Screen Awake state."), "error");
        });
    }

    async request(active: boolean): Promise<void> {
        if (this.state.get().pending) return;
        const generation = this.eventGeneration;
        this.state.update((state) => { state.pending = true; });
        try {
            const status = await api.setKeepScreenAwake(active);
            if (generation === this.eventGeneration) this.apply(status.active);
        } catch (error: unknown) {
            void app.ui.notify(errMessage(error, "Could not change Keep Screen Awake."), "error");
        } finally {
            this.state.update((state) => { state.pending = false; });
        }
    }

    private apply(active: boolean): void {
        this.state.update((state) => { state.active = active; });
    }
}

export const keepScreenAwakeModel = new KeepScreenAwakeModel();
