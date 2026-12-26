import { TGlobalState } from "../../core/state/state";
import { api } from "../../../ipc/renderer/api";
import ipcRendererEvents from "../../../ipc/renderer/renderer-events";
import { settings } from "../settings/settings";
import { mnemeConnection } from "./mneme-connection";
import { isModelMissing, isModelReady, type WikiStatus } from "./mneme-types";
import { mnemeClient } from "./mneme-client";
import { CoalescedRequest } from "../../core/utils/coalesced-request";

/**
 * Shared, always-available Mneme health model.
 *
 * The header indicator must reflect model health even when the config editor is
 * not open, so health can't live in the editor's state. This singleton owns a
 * lightweight `status` probe over loopback MCP and exposes a reactive
 * `{ enabled, running, modelReady }` for the header indicator and the editor.
 *
 *  - `enabled`    — `mneme.enabled` setting (drives indicator *visibility*).
 *  - `running`    — sidecar process up (from the main process).
 *  - `modelReady` — a working embedding model is provisioned (green vs yellow).
 *
 * The probe runs over the **shared** `mnemeConnection` client rather than its own
 * MCP session — a second session to the same loopback sidecar (plus the config
 * editor's) starved the renderer's HTTP connection pool and made `status`
 * hang to the 60 s timeout.
 */
export interface MnemeStatusState {
    enabled: boolean;
    running: boolean;
    url: string;
    modelReady: boolean;
}

const POLL_MS = 30_000;

class MnemeStatusModel {
    readonly state = new TGlobalState<MnemeStatusState>({
        enabled: false,
        running: false,
        url: "",
        modelReady: false,
    });

    private pollTimer: ReturnType<typeof setInterval> | null = null;
    private readonly statusRequest = new CoalescedRequest<WikiStatus | null>(
        // Reuse the shared content connection — the prober no longer opens its own MCP session.
        // `mnemeConnection` owns the lifecycle; if it isn't connected yet, the model is simply not ready
        // and the onStatusChange hook re-probes once it connects.
        async () => {
            const client = mnemeConnection.getClient();
            return client ? mnemeClient.status(client) : null;
        },
        (status) => this.applyStatus(status),
        () => this.probeFailed(),
    );
    /** Failed probes in a row. */
    private failures = 0;
    private modelMissing = false;
    private initialized = false;
    /** One-shot per enabled session: once the sidecar is up and connected and a
     *  probe confirms no embedding model is provisioned, route the user to the
     *  config editor (where they can download it). Re-armed when Mneme is disabled. */
    private autoOpenedConfig = false;
    private autoOpenTimer: ReturnType<typeof setTimeout> | null = null;
    private autoOpenGeneration = 0;

    /** Wire settings + sidecar events. Call once at app startup. */
    init(): void {
        if (this.initialized) return;
        this.initialized = true;

        this.state.update((s) => { s.enabled = !!settings.get("mneme.enabled"); });

        // The singleton health model owns these listeners for the renderer lifetime;
        // no config view/model should tear down the shared status indicator.
        settings.watch("mneme.enabled", (enabledValue) => {
            const enabled = !!enabledValue;
            this.state.update((s) => { s.enabled = enabled; });
            // Re-arm the auto-open so a fresh enable can route to the config editor again.
            if (!enabled) this.autoOpenedConfig = false;
            this.sync();
        });

        ipcRendererEvents.eMnemeStatusChanged.subscribe((s) => {
            this.applySidecar(!!s.running, s.url || "");
        });

        // Probe as soon as the shared connection is up so the indicator turns
        // green promptly instead of waiting for the next 30 s tick.
        mnemeConnection.onStatusChange((status) => {
            if (status === "connected") this.probe();
        });

        void api.getMnemeStatus().then((s) => {
            this.applySidecar(!!s.running, s.url || "");
        });
    }

    /** Re-probe model health now (called by the editor after model-affecting
     *  actions so the indicator updates without waiting for the poll). */
    refresh = (): void => { this.probe(); };

    /** Open the Mneme config editor (focuses an existing one — `addPage` dedupes
     *  by the fixed config page id). Fire-and-forget; lazy import avoids a startup
     *  import cycle. */
    private openConfigEditor(): void {
        void import("../pages").then(({ pages }) => pages.standalonePages.show("mneme-config-page").then((): undefined => undefined));
    }

    private applySidecar(running: boolean, url: string): void {
        this.state.update((s) => {
            s.running = running;
            s.url = url;
            if (!running) s.modelReady = false;
        });
        this.sync();
    }

    private sync(): void {
        const { enabled, running } = this.state.get();
        if (enabled && running) {
            if (!this.pollTimer) {
                this.pollTimer = setInterval(() => {
                    if (!this.statusRequest.busy) this.probe();
                }, POLL_MS);
            }
            this.probe();
        } else {
            this.autoOpenGeneration++;
            if (this.autoOpenTimer) {
                clearTimeout(this.autoOpenTimer);
                this.autoOpenTimer = null;
            }
            if (this.pollTimer) {
                clearInterval(this.pollTimer);
                this.pollTimer = null;
            }
            this.statusRequest.cancel();
            this.failures = 0;
            this.state.update((s) => { s.modelReady = false; });
        }
    }

    private probe(): void {
        const { enabled, running } = this.state.get();
        if (!enabled || !running) return;
        void this.statusRequest.run();
    }

    /** `null` means there is no connection to ask over. */
    private applyStatus(status: WikiStatus | null): void {
        this.failures = 0;
        this.modelMissing = isModelMissing(status);
        const ready = isModelReady(status);
        this.state.update((s) => { s.modelReady = ready; });
        // Mneme without an embedding model is useless, so route the user to the
        // config editor where they can download it. A non-null `status` means this
        // is a definitive read (not a transient probe failure). Once per session
        // (re-armed on disable) → pops once per Persephone start while unprovisioned.
        // `addPage` dedupes by the fixed config page id, so this focuses an existing
        // config page rather than duplicating it.
        if (status && this.modelMissing && !this.autoOpenedConfig) {
            this.autoOpenedConfig = true;
            const generation = ++this.autoOpenGeneration;
            // Wait 500 ms for the definitive health result and related state changes to settle
            // before opening the configuration page.
            this.autoOpenTimer = setTimeout(() => {
                this.autoOpenTimer = null;
                const current = this.state.get();
                if (generation !== this.autoOpenGeneration
                    || !current.enabled || !current.running || !this.modelMissing) return;
                this.openConfigEditor();
            }, 500);
        }
    }

    /** One failed probe (a busy service) keeps the last value; the shared connection's auto-reconnect
     *  handles recovery. */
    private probeFailed(): void {
        if (++this.failures >= 2) this.state.update((s) => { s.modelReady = false; });
    }
}

export const mnemeStatusModel = new MnemeStatusModel();
