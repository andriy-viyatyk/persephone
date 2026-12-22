/**
 * Main process Tor service.
 *
 * Manages a single tor.exe child process shared across all Tor browser
 * partitions. Starts lazily when the first Tor page opens, stops when the
 * last Tor page closes. Each Tor page gets its own ephemeral Electron
 * session with a SOCKS5h proxy pointing to the local Tor daemon.
 */
import path from "path";
import fs from "fs";
import { app, BrowserWindow, session, Session, type WebContents } from "electron";
import { TorChannel, TorIpInfo, TorStatus } from "../ipc/tor-ipc";
import { SidecarProcess } from "./sidecar-process";
import { errMessage } from "../shared/utils";
import { writeFileAtomicSync } from "../shared/node/durable-file";
import { applySessionProxy, lookupGeo } from "./session-proxy";
import { onWebContentsGone } from "./webcontents-lifetime";
import { toForwardSlashPath } from "../shared/platform";
import { resolveTorExecutable } from "./tor-executable";

const TOR_BOOTSTRAP_TIMEOUT_MS = 90_000;
const FETCH_IDLE_GRACE_MS = 60_000;

/** Cap on the exit-IP lookup. Tor is slow, but a hung request must not hang the dialog. */
const LOOKUP_TIMEOUT_MS = 20_000;

/** How long to wait for a killed tor.exe to be reaped before spawning its replacement. */
const PROCESS_EXIT_TIMEOUT_MS = 5_000;

/**
 * Run by the Tor Project itself: never blocks Tor exits, and reports whether the
 * request really arrived over Tor — a stronger signal than the IP alone.
 */
const TOR_CHECK_URL = "https://check.torproject.org/api/ip";

class TorService {
    private activePartitions = new Set<string>();
    /** Fetches hold the shared daemon independently of browser partitions. */
    private fetchLeases = new Map<number, number>();
    private fetchIdleTimer: ReturnType<typeof setTimeout> | undefined;
    /**
     * Every partition carrying the Tor SOCKS proxy: armed, bootstrapped, or retired
     * after its page closed (a retired partition keeps the proxy for the rest of the run).
     * Answers "is this a Tor session?" for the WebRTC and client-certificate policies,
     * which must hold from the first navigation — before `activePartitions` includes it.
     */
    private proxiedPartitions = new Set<string>();
    /**
     * Shared by every partition, and written by both `armPartition` and
     * `startForPartition`. That is sound only because `tor.socks-port` is a single
     * global setting feeding a single shared daemon — a caller awaiting a start can
     * read a value another caller wrote in the meantime, but it is the same value.
     * Per-partition ports would need a `Map<partition, port>` instead.
     */
    private socksPort = 9050;
    /** Retained so `restart()` can respawn without the renderer re-supplying it. */
    private torExePath = "";

    private sidecar = new SidecarProcess({
        name: "Tor",
        isReady: (line) => line.includes("Bootstrapped 100%"),
        readinessTimeoutMs: TOR_BOOTSTRAP_TIMEOUT_MS,
        timeoutMessage: "Tor bootstrap timed out (90 s)",
        exitTimeoutMs: PROCESS_EXIT_TIMEOUT_MS,
        log: (line) => this.broadcastLog(line),
        // Died after bootstrapping. Without this broadcast the page keeps a
        // green dot while Tor is gone — requests fail closed, but the user has
        // no way to know short of opening the info dialog.
        onUnexpectedExit: (code) =>
            this.broadcastStatus("error", `Tor exited with code ${code}`),
    });

    // -------------------------------------------------------------------------
    // Public API
    // -------------------------------------------------------------------------

    /**
     * Point `partition` at the SOCKS port before the daemon exists, so the
     * partition fails closed from the moment it is created.
     *
     * Chromium treats a proxy-less session as DIRECT, so without this every Tor
     * page leaks whatever loads while the daemon is still bootstrapping — and
     * everything, forever, if the bootstrap fails. Arming makes that window
     * surface as ERR_SOCKS_CONNECTION_FAILED instead.
     *
     * Deliberately does **not** touch `activePartitions`: that set (via
     * `isActiveTorPartition`) answers "is this a live, bootstrapped Tor session?"
     * for `tor-src://` and `checkIp`, and an armed partition is not one yet.
     */
    async armPartition(socksPort: number, partition: string): Promise<void> {
        this.socksPort = socksPort;
        await this.setProxyForPartition(partition);
    }

    async startForPartition(
        torExePath: string,
        socksPort: number,
        partition: string,
    ): Promise<{ success: boolean; error?: string }> {
        this.clearFetchIdleTimer();
        this.activePartitions.add(partition);
        this.socksPort = socksPort;
        const resolved = resolveTorExecutable(torExePath);
        if (!resolved.executable) return this.settleStart({ success: false, error: resolved.error }, partition);
        this.torExePath = resolved.executable;

        // Tor already running — just configure the new partition
        if (this.sidecar.isRunning) {
            await this.setProxyForPartition(partition);
            return { success: true };
        }

        // Starts Tor, or joins an in-flight start/restart if one is pending —
        // either way the outcome is applied to this caller's partition.
        const result = await this.sidecar.start(resolved.executable, [
            "-f",
            this.ensureTorrc(socksPort),
        ]);
        return this.settleStart(result, partition);
    }

    /**
     * Apply the outcome of a start attempt to `partition`.
     *
     * The proxy is (re-)applied on **both** outcomes. On success that is what
     * puts traffic on Tor; on failure it is what keeps the partition failing
     * closed — the invariant must hold even for a caller that never armed.
     */
    private async settleStart(
        result: { success: boolean; error?: string },
        partition: string,
    ): Promise<{ success: boolean; error?: string }> {
        if (!result.success) {
            this.activePartitions.delete(partition);
            // The attempt already failed; a session that has gone away too must
            // not turn that into a rejected invoke. Logged rather than swallowed
            // silently, because a partition we could not proxy is a leak risk.
            try {
                await this.setProxyForPartition(partition);
            } catch (err) {
                this.broadcastLog(
                    `Could not apply the fail-closed proxy to ${partition}: ${errMessage(err)}`,
                );
            }
            return result;
        }

        await this.setProxyForPartition(partition);
        return result;
    }

    /**
     * The Tor page closed. Its partition is retired, never set direct: the
     * in-memory session outlives the page, and a service worker, keepalive
     * `fetch` or `sendBeacon` still running on it would otherwise leave from the
     * real address. It stays in `proxiedPartitions` (still a Tor session for the
     * WebRTC and client-certificate policies); a partition id is never reused.
     */
    async stopForPartition(partition: string): Promise<void> {
        this.activePartitions.delete(partition);
        await this.retirePartition(partition);

        this.stopIfIdle();
    }

    async acquireFetch(senderId: number, torExePath: string, socksPort: number): Promise<
        { success: true; socksPort: number } | { success: false; error: string }
    > {
        const resolved = resolveTorExecutable(torExePath);
        if (!resolved.executable) return { success: false, error: resolved.error ?? "Tor failed to start." };
        this.clearFetchIdleTimer();
        this.bumpLease(senderId, 1);
        if (this.sidecar.isRunning) return { success: true, socksPort: this.socksPort };
        if (this.sidecar.pending) {
            const runningPort = this.socksPort;
            const result = await this.sidecar.pending;
            if (!result.success) {
                this.bumpLease(senderId, -1);
                return { success: false, error: result.error ?? "Tor failed to start." };
            }
            return { success: true, socksPort: runningPort };
        }
        this.socksPort = socksPort;
        this.torExePath = resolved.executable;
        let result: { success: boolean; error?: string };
        try {
            result = await this.sidecar.start(resolved.executable, ["-f", this.ensureTorrc(socksPort)]);
        } catch (error: unknown) {
            this.bumpLease(senderId, -1);
            return { success: false, error: errMessage(error, "Tor failed to start.") };
        }
        if (!result.success) {
            this.bumpLease(senderId, -1);
            return { success: false, error: result.error ?? "Tor failed to start." };
        }
        return { success: true, socksPort: this.socksPort };
    }

    releaseFetch(senderId: number): void {
        this.bumpLease(senderId, -1);
        this.stopIfIdle(true);
    }

    releaseAllFetch(senderId: number): void {
        const held = this.fetchLeases.has(senderId);
        this.fetchLeases.delete(senderId);
        this.stopIfIdle(held);
    }

    private bumpLease(senderId: number, delta: number): void {
        const next = Math.max(0, (this.fetchLeases.get(senderId) ?? 0) + delta);
        if (next === 0) this.fetchLeases.delete(senderId);
        else this.fetchLeases.set(senderId, next);
    }

    private clearFetchIdleTimer(): void {
        if (this.fetchIdleTimer !== undefined) clearTimeout(this.fetchIdleTimer);
        this.fetchIdleTimer = undefined;
    }

    private stopIfIdle(afterFetch = false): void {
        if (this.activePartitions.size !== 0 || this.fetchLeases.size !== 0) return;
        this.clearFetchIdleTimer();
        if (afterFetch) {
            this.fetchIdleTimer = setTimeout(() => {
                this.fetchIdleTimer = undefined;
                if (this.activePartitions.size === 0 && this.fetchLeases.size === 0) this.sidecar.stop();
            }, FETCH_IDLE_GRACE_MS);
        } else {
            this.sidecar.stop();
        }
    }

    shutdown(): void {
        this.clearFetchIdleTimer();
        this.sidecar.stop();
        this.activePartitions.clear();
        this.proxiedPartitions.clear();
        this.fetchLeases.clear();
    }

    /**
     * True only while `partition` belongs to a live, bootstrapped Tor page.
     * Gates the `tor-src://` handler so the scheme is inert whenever no
     * Tor page is running — do not relax this to a plain `activePartitions` check.
     */
    isActiveTorPartition(partition: string): boolean {
        return this.sidecar.isRunning && this.activePartitions.has(partition);
    }

    /** True when `ses` belongs to a Tor page, armed or live. */
    isTorSession(ses: Session): boolean {
        for (const partition of this.proxiedPartitions) {
            if (session.fromPartition(partition) === ses) return true;
        }
        return false;
    }

    /** Find the live Tor partition that owns an originating browser Session. */
    findActivePartitionForSession(originatingSession: Session): string | undefined {
        for (const partition of this.activePartitions) {
            if (session.fromPartition(partition) === originatingSession) return partition;
        }
        return undefined;
    }

    getStatus(): {
        running: boolean;
        pending: boolean;
        activePartitionCount: number;
        activePartitions: string[];
        socksPort: number;
        torExeConfigured: boolean;
    } {
        return {
            running: this.sidecar.isRunning,
            pending: this.sidecar.pending !== null,
            activePartitionCount: this.activePartitions.size,
            activePartitions: [...this.activePartitions],
            socksPort: this.socksPort,
            torExeConfigured: !!this.torExePath,
        };
    }

    /**
     * Restart tor.exe so fresh circuits — and normally a new exit node — are
     * used, then re-apply the proxy to every active partition.
     *
     * The daemon is shared, so this affects all open Tor pages, not just
     * `partition`. Status is broadcast so their indicators stay honest.
     */
    async restart(partition: string): Promise<{ success: boolean; error?: string }> {
        if (!this.isActiveTorPartition(partition)) {
            return { success: false, error: "No live Tor session for this page." };
        }
        if (!this.torExePath) {
            return { success: false, error: "Tor executable path is not configured." };
        }

        // A start or another restart is already in flight — join it rather than
        // spawning a second daemon onto the same DataDirectory. The sidecar
        // registers its pending promise synchronously, so two concurrent
        // callers cannot both get past this check while the first is awaiting
        // the old process's exit. A joiner may resolve before the initiating
        // call has re-applied proxies and broadcast the final status — that is
        // safe: the initiator still does both, and the joiner's result value
        // is identical.
        const pending = this.sidecar.pending;
        if (pending) {
            return pending;
        }

        return this.runRestart();
    }

    private async runRestart(): Promise<{ success: boolean; error?: string }> {
        this.broadcastStatus("connecting");
        this.broadcastLog("Reconnecting: restarting Tor...");

        // Tor holds a `lock` file inside DataDirectory; spawning a replacement
        // while the old process still holds it fails with "Could not lock data
        // directory", so the sidecar's restart waits for the exit first.
        let result: { success: boolean; error?: string };
        try {
            result = await this.sidecar.restart(this.torExePath, [
                "-f",
                this.ensureTorrc(this.socksPort),
            ]);
        } catch (err) {
            result = { success: false, error: errMessage(err) };
        }

        if (result.success) {
            // Re-apply to every partition, not just the caller — they all lost
            // their proxy with the old process. setProxyForPartition also closes
            // existing connections, which is what forces sockets off retired
            // circuits instead of letting keep-alives outlive the restart.
            await Promise.all(
                [...this.activePartitions].map((p) => this.setProxyForPartition(p)),
            );
            this.broadcastLog("Tor reconnected.");
        }

        this.broadcastStatus(result.success ? "connected" : "error", result.error);
        return result;
    }

    /**
     * Look up what the outside world sees for this Tor session: the exit IP,
     * whether traffic really is exiting through Tor, and an approximate location.
     *
     * Runs in main because the SOCKS proxy is bound to the page's session
     * partition — a renderer-side fetch would go out unproxied and hand the
     * checker the user's real IP, defeating the purpose.
     *
     * Never rejects: failures are reported in the returned `error`.
     */
    async checkIp(partition: string): Promise<TorIpInfo> {
        if (!this.isActiveTorPartition(partition)) {
            return { ip: "", isTor: null, error: "No live Tor session for this page." };
        }

        const ses = session.fromPartition(partition);
        const info: TorIpInfo = { ip: "", isTor: null };

        try {
            const res = await ses.fetch(TOR_CHECK_URL, {
                cache: "no-store",
                signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = await res.json() as { IP?: string; IsTor?: boolean };
            info.ip = typeof data.IP === "string" ? data.IP : "";
            info.isTor = typeof data.IsTor === "boolean" ? data.IsTor : null;
        } catch (err) {
            info.error = `Could not reach check.torproject.org: ${errMessage(err)}`;
        }

        // Geo is a bonus — a dead or rate-limiting provider must still leave the
        // IP visible, so failures here never touch `info.error`.
        const geo = await lookupGeo(ses);
        if (geo) {
            const { ip, ...location } = geo;
            Object.assign(info, location);
            if (!info.ip && ip) info.ip = ip;
        }

        if (!info.ip && !info.error) {
            info.error = "Could not determine the exit IP address.";
        }
        return info;
    }

    // -------------------------------------------------------------------------
    // torrc generation
    // -------------------------------------------------------------------------

    private ensureTorrc(socksPort: number): string {
        const torDir = path.join(app.getPath("userData"), "tor");
        const torrcPath = path.join(torDir, "torrc");
        const dataDir = path.join(torDir, "data");

        if (!fs.existsSync(torDir)) {
            fs.mkdirSync(torDir, { recursive: true });
        }
        if (!fs.existsSync(dataDir)) {
            fs.mkdirSync(dataDir, { recursive: true });
        }

        // Only generate if not exists — user may have customized it
        if (!fs.existsSync(torrcPath)) {
            const content = [
                `SocksPort ${socksPort}`,
                `DataDirectory ${toForwardSlashPath(dataDir)}`,
            ].join("\n");
            writeFileAtomicSync(torrcPath, content);
        }

        return torrcPath;
    }

    // -------------------------------------------------------------------------
    // Session proxy management
    // -------------------------------------------------------------------------

    private async setProxyForPartition(partition: string): Promise<void> {
        this.proxiedPartitions.add(partition);
        await applySessionProxy(
            session.fromPartition(partition),
            `socks5://127.0.0.1:${this.socksPort}`,
        );
    }

    /**
     * Keep a closed page's partition on the Tor SOCKS port — with the daemon
     * stopped every request fails (`ERR_SOCKS_CONNECTION_FAILED`); with another
     * Tor page running a straggler still goes over Tor — and drop what could
     * send later traffic: pooled connections (`applySessionProxy` closes them),
     * service workers, cache storage and the HTTP cache.
     */
    private async retirePartition(partition: string): Promise<void> {
        const ses = session.fromPartition(partition);
        try {
            await this.setProxyForPartition(partition);
            await ses.clearStorageData();
            await ses.clearCache();
            // Electron never destroys the session, so drop the rest of what it holds in memory too.
            await Promise.all([ses.clearCodeCaches({}), ses.clearHostResolverCache(), ses.clearAuthCache()]);
        } catch (err) {
            this.broadcastLog(`Could not fully retire ${partition}: ${errMessage(err)}`);
        }
    }

    // -------------------------------------------------------------------------
    // Log broadcasting
    // -------------------------------------------------------------------------

    /**
     * Push a status change to every window. Only `restart()` uses this;
     * the initial start still reports through its invoke result.
     */
    private broadcastStatus(status: TorStatus, error?: string): void {
        for (const win of BrowserWindow.getAllWindows()) {
            try {
                if (!win.isDestroyed()) {
                    win.webContents.send(TorChannel.status, { status, error });
                }
            } catch {
                // Window may be closing
            }
        }
    }

    private broadcastLog(line: string): void {
        console.log(`[Tor] ${line}`);
        for (const win of BrowserWindow.getAllWindows()) {
            try {
                if (!win.isDestroyed()) {
                    win.webContents.send(TorChannel.log, line);
                }
            } catch {
                // Window may be closing
            }
        }
    }

    async acquireFetchForSender(sender: WebContents, torExePath: string, socksPort: number): Promise<unknown> {
        const senderId = sender.id;
        if (!this.fetchLeaseSenders.has(senderId)) {
            this.fetchLeaseSenders.add(senderId);
            const releaseSender = () => {
                this.fetchLeaseSenders.delete(senderId);
                this.releaseAllFetch(senderId);
            };
            onWebContentsGone(sender, releaseSender, { events: ["destroyed", "render-process-gone"] });
        }
        return this.acquireFetch(senderId, torExePath, socksPort);
    }

    releaseFetchForSender(sender: WebContents): void {
        this.releaseFetch(sender.id);
    }

    private readonly fetchLeaseSenders = new Set<number>();
}

// ── Singleton ───────────────────────────────────────────────────────────────

const torService = new TorService();

export { torService };
