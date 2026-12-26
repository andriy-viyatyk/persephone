import type { TrayBackend } from "./tray-service";

/** Windows always has a notification area, so the answer is static; a missing tray is a defect and is rethrown. */
export class WindowsTrayBackend implements TrayBackend {
    readonly pending: Promise<void> | undefined = undefined;
    available(): boolean { return true; }
    onTrayCreated(): void {}
    onTrayCreateFailed(error: unknown): never { throw error; }
    refresh(): Promise<void> { return Promise.resolve(); }
}
