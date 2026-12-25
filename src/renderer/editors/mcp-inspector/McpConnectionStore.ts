import { debounce, errMessage } from "../../../shared/utils";
import { readJsonData, reportLocked, reportSaveFailed } from "../../api/data-file-report";
import { registerDataFlusher } from "../../api/data-files";
import { fs as appFs } from "../../api/fs";
import { TOneState } from "../../core/state/state";
import { McpTransportType } from "./McpConnectionManager";
import { splitArguments } from "./stdio-args";

// ============================================================================
// Types
// ============================================================================

export interface SavedMcpConnection {
    id: string;
    name: string;
    transport: McpTransportType;
    url: string;
    command: string;
    args: string;
    createdAt: number;
    lastUsedAt: number;
}

export interface McpConnectionStoreState {
    connections: SavedMcpConnection[];
}

// ============================================================================
// Store
// ============================================================================

const FILE_NAME = "mcp-connections.json";

class McpConnectionStore {
    private _loading: Promise<void> | undefined;
    /** A change is waiting for the debounced write. */
    private writePending = false;

    readonly state = new TOneState<McpConnectionStoreState>({ connections: [] });

    constructor() {
        registerDataFlusher(() => this.writePending ? this.write() : Promise.resolve());
    }

    /** Ensure connections are loaded from disk. Safe to call multiple times. */
    async load(): Promise<void> {
        try {
            await this.ensureLoaded();
        } catch (error: unknown) {
            // Locked: the list stays empty and is read again next time.
            console.warn("[mcp-connections] not read:", errMessage(error));
        }
    }

    /** Rejects when the file is locked. A change is made only on a list that was read, so none replaces it. */
    private ensureLoaded(): Promise<void> {
        this._loading ??= this.read().catch(async (error: unknown) => {
            this._loading = undefined;
            reportLocked(await appFs.dataFileName(FILE_NAME));
            throw error;
        });
        return this._loading;
    }

    private async read(): Promise<void> {
        await appFs.prepareDataFile(FILE_NAME, "[]");
        const connections = await readJsonData(await appFs.dataFileName(FILE_NAME), (value) => {
            if (!Array.isArray(value)) throw new Error("Not a list of connections.");
            return value as SavedMcpConnection[];
        });
        if (connections) this.state.set({ connections });
    }

    /** Save or update a connection. Returns the saved connection. */
    async save(conn: {
        id?: string;
        name: string;
        transport: McpTransportType;
        url: string;
        command: string;
        args: string;
    }): Promise<SavedMcpConnection> {
        await this.ensureLoaded();
        const now = Date.now();
        const connections = [...this.state.get().connections];

        // Update existing by ID
        if (conn.id) {
            const idx = connections.findIndex((c) => c.id === conn.id);
            if (idx >= 0) {
                connections[idx] = { ...connections[idx], ...conn, lastUsedAt: now };
                this.state.set({ connections });
                this.scheduleWrite();
                return connections[idx];
            }
        }

        // Check for duplicate by config
        const existing = this.findByConfig(conn.transport, conn.url, conn.command, conn.args);
        if (existing) {
            const idx = connections.findIndex((c) => c.id === existing.id);
            if (idx >= 0) {
                connections[idx] = { ...connections[idx], name: conn.name, lastUsedAt: now };
                this.state.set({ connections });
                this.scheduleWrite();
                return connections[idx];
            }
        }

        // Create new
        const saved: SavedMcpConnection = {
            id: crypto.randomUUID(),
            name: conn.name,
            transport: conn.transport,
            url: conn.url,
            command: conn.command,
            args: conn.args,
            createdAt: now,
            lastUsedAt: now,
        };
        connections.push(saved);
        this.state.set({ connections });
        this.scheduleWrite();
        return saved;
    }

    /** Delete a connection by ID. */
    async delete(id: string): Promise<void> {
        await this.ensureLoaded();
        const connections = this.state.get().connections.filter((c) => c.id !== id);
        this.state.set({ connections });
        this.scheduleWrite();
    }

    /** Find an existing connection: the same URL, or the same command with the same arguments. */
    findByConfig(transport: McpTransportType, url: string, command: string, args: string): SavedMcpConnection | undefined {
        const wanted = JSON.stringify(splitArguments(args));
        return this.state.get().connections.find((c) => {
            if (c.transport !== transport) return false;
            if (transport === "http") return c.url === url;
            return c.command === command && JSON.stringify(splitArguments(c.args ?? "")) === wanted;
        });
    }

    private scheduleWrite(): void {
        this.writePending = true;
        this.writeLater();
    }

    private async write(): Promise<void> {
        this.writePending = false;
        try {
            await appFs.saveDataFile(FILE_NAME, JSON.stringify(this.state.get().connections, null, 4));
        } catch (error: unknown) {
            this.writePending = true;
            throw error;
        }
    }

    private writeLater = debounce(() => {
        // The change stays pending: the next save or the flush retries.
        if (this.writePending) void this.write().catch(async (error: unknown) => {
            reportSaveFailed(await appFs.dataFileName(FILE_NAME), error);
        });
    }, 500);
}

export const mcpConnectionStore = new McpConnectionStore();
