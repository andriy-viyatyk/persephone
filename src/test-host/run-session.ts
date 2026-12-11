import type { HostConfiguration } from "../ipc/test-host-protocol.js";
import type { McpClient, Timeouts } from "./client.js";
import type { ContextSetup } from "./context-setup.js";
import type { TestLauncher } from "./launcher.js";
import type { TestLog } from "./test-log.js";
import { TestWindowOwner } from "./test-window.js";
import { scaleTimeout } from "./timeouts.js";

/** Run-wide inputs plus "which MCP client is current"; the one place that follows the launcher across restarts. */
export class RunSession {
    readonly configuration: HostConfiguration;
    readonly timeouts: Timeouts;
    readonly launcher: TestLauncher;
    readonly log: TestLog;
    readonly outputDirectory?: string;
    readonly setup?: ContextSetup;
    private lastSeen?: McpClient;
    private window?: TestWindowOwner;

    constructor(parts: { configuration: HostConfiguration; timeouts: Timeouts; launcher: TestLauncher; log: TestLog; outputDirectory?: string; setup?: ContextSetup }) {
        this.configuration = parts.configuration;
        this.timeouts = parts.timeouts;
        this.launcher = parts.launcher;
        this.log = parts.log;
        this.outputDirectory = parts.outputDirectory;
        this.setup = parts.setup;
    }

    /** The launcher's client when it has one, else the last client this session saw (a restart in flight keeps the previous one). */
    get client(): McpClient {
        const current = this.launcher.client ?? this.lastSeen;
        if (!current) throw new Error("MCP client is not available: the app has not been started.");
        this.lastSeen = current;
        return current;
    }

    /** Same fallback, never throws; for teardown code that must cope with a run that never started. */
    get currentClient(): McpClient | undefined { return this.launcher.client ?? this.lastSeen; }

    get testWindow(): TestWindowOwner {
        if (!this.window) throw new Error("The test window is not open.");
        return this.window;
    }

    get hasTestWindow(): boolean { return this.window !== undefined; }

    async startApp(): Promise<McpClient> {
        const started = await this.launcher.start();
        this.lastSeen = started;
        started.setStorageStateRedactor(this.log.redactor);
        return started;
    }

    async openTestWindow(): Promise<TestWindowOwner> {
        const { attach, window, windowName } = this.configuration;
        this.window = await TestWindowOwner.start(this.client, attach, window, windowName);
        return this.window;
    }

    /** Scaled per-phase timeout: a test's own value, else `--test-timeout`. */
    phaseTimeout(descriptorTimeout?: number): number {
        return scaleTimeout(descriptorTimeout ?? this.configuration.testTimeout, this.timeouts.scale);
    }
}
