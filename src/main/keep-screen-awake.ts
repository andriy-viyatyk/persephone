import { powerSaveBlocker } from "electron";
import { openWindows } from "./open-windows";

export interface KeepScreenAwakeStatus {
    active: boolean;
}

class KeepScreenAwakeService {
    private blockerId: number | undefined;

    getKeepScreenAwake(): KeepScreenAwakeStatus {
        return { active: this.blockerId !== undefined && powerSaveBlocker.isStarted(this.blockerId) };
    }

    setKeepScreenAwake(enabled: boolean): KeepScreenAwakeStatus {
        if (typeof enabled !== "boolean") throw new TypeError("Keep Screen Awake must be a boolean.");

        const before = this.getKeepScreenAwake();
        if (enabled) {
            if (!before.active) {
                const id = powerSaveBlocker.start("prevent-display-sleep");
                this.blockerId = id;
                if (!powerSaveBlocker.isStarted(id)) throw new Error("Could not start the display sleep blocker.");
            }
        } else if (this.blockerId !== undefined) {
            const id = this.blockerId;
            if (powerSaveBlocker.isStarted(id) && !powerSaveBlocker.stop(id) && powerSaveBlocker.isStarted(id)) {
                throw new Error("Could not stop the display sleep blocker.");
            }
            this.blockerId = undefined;
        }

        const status = this.getKeepScreenAwake();
        if (before.active !== status.active) openWindows.send("eKeepScreenAwakeChanged", status);
        return status;
    }

    dispose(): void {
        if (this.blockerId === undefined) return;
        const id = this.blockerId;
        if (powerSaveBlocker.isStarted(id)) powerSaveBlocker.stop(id);
        if (!powerSaveBlocker.isStarted(id)) this.blockerId = undefined;
    }
}

export const keepScreenAwake = new KeepScreenAwakeService();
