import { openWindows } from "../../windows/open-windows";
import type { OpenWindowData } from "../../windows/open-windows";
import { errMessage } from "../../../shared/utils";
import { isCoded } from "../../../shared/coded-error";
import { WINDOW_READY_TIMEOUT_MS } from "../../windows/window-readiness";
import { normalizeWindowName } from "../../windows/window-names";
import { markRunnerWindow } from "../../test-mode/runner-windows";

interface TestWindowIdentity { index: number; windowId: number; name?: string; }

/** Owns window selection and the lifetime of windows created specifically for attached tests. */
export class TestWindowOperations {
    private readonly created = new Map<string, TestWindowIdentity>();

    constructor(private readonly windows = openWindows) {}

    async createTestWindow(): Promise<TestWindowIdentity> {
        const record = this.windows.createWindow();
        const identity = this.identityOf(record);
        this.created.set(this.key(identity), identity);
        markRunnerWindow(record.window?.window);
        try {
            await this.waitForWindow(identity.index);
            this.assertLive(identity);
            return identity;
        } catch (error) {
            try {
                this.disposeTestWindow(identity.index, identity.windowId);
            } catch (cleanupError) {
                throw new Error(`Test window setup failed: ${errMessage(error)}; cleanup failed: ${errMessage(cleanupError)}`, { cause: cleanupError });
            }
            throw error;
        }
    }

    selectTestWindow(selector: string): TestWindowIdentity | { count: number } {
        if (typeof selector !== "string" || !selector) throw new Error("Window selector requires a window index, name: or title substring.");
        if (selector.startsWith("name:")) {
            const name = normalizeWindowName(selector.slice(5)).toLowerCase();
            const matches = this.windows.allWindowData().flatMap((record) => {
                if (record.boardRoot || record.name?.toLowerCase() !== name) return [];
                const identity = this.liveIdentity(record);
                return identity ? [identity] : [];
            });
            return matches.length === 1 ? matches[0] : { count: matches.length };
        }
        const numeric = /^\d+$/.test(selector);
        if (numeric) {
            const index = Number(selector);
            if (!Number.isSafeInteger(index)) throw new Error("Window selector numeric index must be a non-negative safe integer.");
            const record = this.windows.findWindowDataByIndex(index);
            const identity = record && this.liveIdentity(record);
            return identity ?? { count: 0 };
        }
        const normalized = selector.toLocaleLowerCase();
        const matches = this.windows.allWindowData().flatMap((record) => {
            const identity = this.liveIdentity(record);
            if (!identity || record.boardRoot) return [];
            const title = record.window?.window.getTitle() ?? "";
            return title.toLocaleLowerCase().includes(normalized) ? [identity] : [];
        });
        return matches.length === 1 ? matches[0] : { count: matches.length };
    }

    async createOrSelectNamedTestWindow(value: string): Promise<TestWindowIdentity & { created: boolean }> {
        const name = normalizeWindowName(value);
        const key = name.toLowerCase();
        const existing = this.windows.allWindowData().find((record) => !record.boardRoot && record.name?.toLowerCase() === key);
        if (existing) {
            const identity = this.liveIdentity(existing);
            if (!identity) throw new Error(`Window name "${name}" is reserved by a closed window. Open or rename that window before reusing the name.`);
            await this.waitForWindow(existing.index);
            this.assertLive(identity);
            return { ...identity, name, created: false };
        }
        const record = this.windows.createWindow();
        const identity = this.identityOf(record);
        this.created.set(this.key(identity), identity);
        markRunnerWindow(record.window?.window);
        try {
            this.windows.setWindowName(identity.index, name);
            await this.waitForWindow(identity.index);
            this.assertLive(identity);
            this.created.delete(this.key(identity));
            return { ...identity, name, created: true };
        } catch (error) {
            try { this.disposeTestWindow(identity.index, identity.windowId); }
            catch (cleanupError) { throw new Error(`Named test window setup failed: ${errMessage(error)}; cleanup failed: ${errMessage(cleanupError)}`, { cause: cleanupError }); }
            throw error;
        }
    }

    disposeTestWindow(index: number, windowId: number): void {
        const identity = { index, windowId };
        if (!this.created.has(this.key(identity))) throw new Error("Only a window created by this test runner can be disposed.");
        this.assertLive(identity);
        this.windows.disposeTestWindow(index, windowId);
        this.created.delete(this.key(identity));
    }

    private async waitForWindow(index: number): Promise<void> {
        try {
            await this.windows.waitUntilReady(index, { timeoutMs: WINDOW_READY_TIMEOUT_MS });
        } catch (error: unknown) {
            if (!isCoded(error)) throw error;
            throw new Error(error.code === "timeout"
                ? "The test window did not become ready before the startup timeout."
                : "The test window was closed or replaced; the run stopped.", { cause: error });
        }
    }

    private assertLive(identity: TestWindowIdentity): void {
        const record = this.windows.findWindowDataByIndex(identity.index);
        if (!record || this.liveIdentity(record)?.windowId !== identity.windowId) {
            throw new Error("The test window was closed or replaced; the run stopped.");
        }
    }

    private liveIdentity(record: OpenWindowData): TestWindowIdentity | undefined {
        const window = record.window?.window;
        if (!window || window.isDestroyed()) return undefined;
        return { index: record.index, windowId: window.id, ...(record.name ? { name: record.name } : {}) };
    }

    private identityOf(record: OpenWindowData): TestWindowIdentity {
        const identity = this.liveIdentity(record);
        if (!identity) throw new Error("The test window closed before it could be identified.");
        return identity;
    }

    private key(identity: TestWindowIdentity): string { return `${identity.index}:${identity.windowId}`; }
}
