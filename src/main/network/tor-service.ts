/**
 * Main process Tor service.
 *
 * Manages a single tor.exe child process shared across all Tor browser
 * partitions. Starts lazily when the first Tor page opens, stops when the
 * last Tor session ends and no fetch holds it. Each Tor page gets its own
 * ephemeral Electron session with a SOCKS5h proxy pointing to the local Tor daemon.
 */
import path from "path";
import { app, BrowserWindow, session, Session, type WebContents } from "electron";
import { TorChannel, TorIpInfo, TorStatus } from "../../ipc/tor-ipc";
import { SidecarProcess, type SidecarStartResult } from "../processes/sidecar-process";
import { errMessage } from "../../shared/utils";
import { applySessionProxy, DEAD_PROXY_RULES, lookupGeo, PROXY_LOOPBACK_TOO } from "./session-proxy";
import type { PrivateSessionEnd } from "../browser/private-session";
import { onWebContentsGone } from "../ipc/webcontents-lifetime";
import { resolveTorExecutable } from "./tor-executable";
import { prepareTorrc } from "./tor-torrc";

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
     * Every partition of a Tor page: armed, bootstrapped, or ended. Its proxy is the SOCKS port while our daemon is
     * ready and the dead proxy otherwise; an ended partition stays on the dead proxy for the rest of the run.
     * Answers "is this a Tor session?" for the WebRTC and client-certificate policies,
     * which must hold from the first navigation — before `activePartitions` includes it.
     */
    private proxiedPartitions = new Set<string>();
    /**
     * The port of the daemon that runs or is starting. A changed `tor.socks-port` setting therefore
     * applies at the next start. Shared by every partition, like the daemon.
     */
    private socksPort = 9050;
    /** Partitions whose page is gone: they never point at the port again. */
    private readonly endedPartitions = new Set<string>();
    /** Partitions whose SOCKS proxy was applied: the ones a webview may be attached on. */
    private routedPartitions = new Set<string>();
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
        onUnexpectedExit: (code) => {
            void this.repoint();
            this.broadcastStatus("error", `Tor exited with code ${code}`);
        },
    });

    // -------------------------------------------------------------------------
    // Public API
    // -------------------------------------------------------------------------

    /**
     * Put `partition` on the dead proxy before the daemon is ready (on the SOCKS port when it already is), so the
     * partition fails closed from the moment it is created.
     *
     * Chromium treats a proxy-less session as DIRECT, so without this every Tor
     * page leaks whatever loads while the daemon is still bootstrapping — and
     * everything, forever, if the bootstrap fails. Arming makes that window
     * surface as a proxy error instead.
     *
     * Deliberately does **not** touch `activePartitions`: that set (via
     * `isActiveTorPartition`) answers "is this a live, bootstrapped Tor session?"
     * for `tor-src://` and `checkIp`, and an armed partition is not one yet.
     */
    async armPartition(partition: string): Promise<void> {
        await this.setProxyForPartition(partition);
    }

    async startForPartition(
        torExePath: string,
        socksPort: number,
        partition: string,
    ): Promise<{ success: boolean; error?: string }> {
        this.clearFetchIdleTimer();
        this.activePartitions.add(partition);
        const resolved = resolveTorExecutable(torExePath);
        if (!resolved.executable) return this.settleStart({ success: false, error: resolved.error }, partition);
        this.torExePath = resolved.executable;

        // Starts Tor, or joins an in-flight start/restart if one is pending —
        // either way the outcome is applied to this caller's partition.
        const result = this.sidecar.isRunning
            ? { success: true }
            : await (this.sidecar.pending ?? this.spawnDaemon(resolved.executable, socksPort));
        return this.settleStart(result, partition);
    }

    /**
     * The one way the daemon is spawned: torrc first, so that Tor listens on `port`. Synchronous up to the
     * `sidecar` call, which registers the pending start: two callers cannot both spawn.
     */
    private async spawnDaemon(executable: string, port: number, restart = false): Promise<SidecarStartResult> {
        let args: string[];
        try {
            args = ["-f", prepareTorrc(path.join(app.getPath("userData"), "tor"), port)];
        } catch (error: unknown) {
            return { success: false, error: errMessage(error) };
        }
        this.socksPort = port;
        const starting = restart ? this.sidecar.restart(executable, args) : this.sidecar.start(executable, args);
        // A restart has stopped the old daemon by now: its port is free, so every session leaves it.
        if (restart) void this.repoint();
        const result = await starting;
        await this.repoint();
        return result;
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
     * The Tor page is gone. Its session stays on the dead proxy for the rest of the run (never direct: a straggler
     * must not leave from the real address) and in `proxiedPartitions`; the daemon stops when nothing else uses it.
     */
    privateSessionEnd(partition: string): PrivateSessionEnd {
        return {
            keepRoute: async () => {
                this.activePartitions.delete(partition); // first: tor-src, checkIp, restart go inert
                this.endedPartitions.add(partition);
                await this.setProxyForPartition(partition);
            },
            afterEmptied: () => this.stopIfIdle(),
        };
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
            const result = await this.sidecar.pending;
            if (!result.success) {
                this.bumpLease(senderId, -1);
                return { success: false, error: result.error ?? "Tor failed to start." };
            }
            return { success: true, socksPort: this.socksPort };
        }
        this.torExePath = resolved.executable;
        let result: { success: boolean; error?: string };
        try {
            result = await this.spawnDaemon(resolved.executable, socksPort);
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
                if (this.activePartitions.size === 0 && this.fetchLeases.size === 0) this.stopDaemon();
            }, FETCH_IDLE_GRACE_MS);
        } else {
            this.stopDaemon();
        }
    }

    shutdown(): void {
        this.clearFetchIdleTimer();
        this.sidecar.stop();
        this.activePartitions.clear();
        this.proxiedPartitions.clear();
        this.routedPartitions.clear();
        this.fetchLeases.clear();
    }

    /**
     * True only while `partition` belongs to a live, bootstrapped Tor page.
     * Gates the `tor-src://` handler so the scheme is inert whenever no
     * Tor page is running — do not relax this to a plain `activePartitions` check.
     */
    isActiveTorPartition(partition: string): boolean {
        // `hasRoute`: a partition whose proxy could not be applied is never live.
        return this.sidecar.isRunning && this.activePartitions.has(partition) && this.hasRoute(partition);
    }

    /** True once the proxy of `partition` is applied. An ended partition keeps the fact: it keeps the proxy. */
    hasRoute(partition: string): boolean {
        return this.routedPartitions.has(partition);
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
            // A restart keeps the running port.
            result = await this.spawnDaemon(this.torExePath, this.socksPort, true);
        } catch (err) {
            result = { success: false, error: errMessage(err) };
        }

        // The spawn re-applied every proxy, which also closes existing connections: that forces sockets off
        // retired circuits instead of letting keep-alives outlive the restart.
        if (result.success) this.broadcastLog("Tor reconnected.");

        this.broadcastStatus(result.success ? "connected" : "error", result.error);
        // Every page may have closed while the old process was exiting: its stop found no process.
        // A pending fetch grace timer keeps the daemon.
        if (this.activePartitions.size === 0 && this.fetchLeases.size === 0 && this.fetchIdleTimer === undefined) {
            this.stopDaemon();
        }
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
    // Session proxy management
    // -------------------------------------------------------------------------

    /** The SOCKS port only while our own daemon is ready: else another program on that port would get the requests. */
    private async setProxyForPartition(partition: string): Promise<void> {
        this.proxiedPartitions.add(partition);
        const live = this.sidecar.isRunning && !this.endedPartitions.has(partition);
        await applySessionProxy(
            session.fromPartition(partition),
            live ? `socks5://127.0.0.1:${this.socksPort}` : DEAD_PROXY_RULES,
            PROXY_LOOPBACK_TOO,
        );
        this.routedPartitions.add(partition);
    }

    /** Every Tor session follows the daemon. One that cannot be moved is logged and must not fail the others. */
    private async repoint(): Promise<void> {
        await Promise.all([...this.proxiedPartitions].map((p) => this.setProxyForPartition(p).catch((error: unknown) => {
            this.broadcastLog(`Could not apply the proxy to ${p}: ${errMessage(error)}`);
        })));
    }

    private stopDaemon(): void {
        if (this.sidecar.stop()) void this.repoint();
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
            onWebContentsGone(sender, releaseSender);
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
