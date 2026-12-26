import { Terminal } from "@xterm/headless";
import { SerializeAddon } from "@xterm/addon-serialize";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import type { PtyFlow } from "./pty-flow";

/** Same as the Terminal board's xterm scrollback, so a re-attached tab loses no more history than a live one. */
export const MIRROR_SCROLLBACK_LINES = 5000;
/** Unparsed characters: above HIGH the pty waits, at LOW it runs again. xterm throws above 50 million. */
export const MIRROR_BACKLOG_HIGH_CHARS = 1024 * 1024;
export const MIRROR_BACKLOG_LOW_CHARS = 256 * 1024;

/** Headless copy of what a session's terminal shows, kept so a new consumer can be given the exact screen. */
export class ScreenMirror {
    private readonly term: Terminal;
    private readonly serializer = new SerializeAddon();
    private backlog = 0;
    private disposed = false;
    /** The last shell-integration marker (OSC 133 A, B, C or D) that was parsed; empty without integration. */
    private lastMarker = "";

    constructor(cols: number, rows: number, private readonly flow: PtyFlow) {
        this.term = new Terminal({ allowProposedApi: true, scrollback: MIRROR_SCROLLBACK_LINES, cols, rows });
        // Same cell widths for wide and emoji characters as the board's xterm.
        this.term.loadAddon(new Unicode11Addon() as never);
        this.term.unicode.activeVersion = "11";
        this.term.loadAddon(this.serializer as never);
        this.term.parser.registerOscHandler(133, (data) => {
            const marker = data.split(";", 1)[0];
            if (/^[ABCD]$/.test(marker)) this.lastMarker = marker;
            return false;
        });
    }

    /** Never awaited. The newest output is always queued; a backlog holds the pty. */
    write(data: string): void {
        if (this.disposed) return;
        const length = data.length;
        // The callback always runs later (xterm parses on a timer), so counting after the call is safe.
        this.term.write(data, () => {
            this.backlog -= length;
            if (!this.disposed && this.backlog <= MIRROR_BACKLOG_LOW_CHARS) this.flow.release("mirror");
        });
        this.backlog += length;
        if (this.backlog > MIRROR_BACKLOG_HIGH_CHARS) this.flow.hold("mirror");
    }

    resize(cols: number, rows: number): void { this.term.resize(cols, rows); }

    /** Marks the boundary now: output written after this call is not in the result (xterm's write queue is FIFO).
     *  The screen ends with the last shell-integration marker, so a consumer knows where the shell is. */
    snapshot(): Promise<string> {
        return new Promise((resolve, reject) => this.term.write("", () => {
            if (this.disposed) { resolve(""); return; }
            // A throw inside a write callback would end the host process.
            try {
                const marker = this.lastMarker ? `\u001b]133;${this.lastMarker}\u0007` : "";
                resolve(this.serializer.serialize() + marker);
            } catch (error) { reject(error); }
        }));
    }

    dispose(): void {
        this.disposed = true;
        this.flow.release("mirror");
        this.term.dispose();
    }
}
