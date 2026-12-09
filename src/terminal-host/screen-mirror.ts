import { Terminal } from "@xterm/headless";
import { SerializeAddon } from "@xterm/addon-serialize";
import { Unicode11Addon } from "@xterm/addon-unicode11";

/** Same as the Terminal board's xterm scrollback, so a re-attached tab loses no more history than a live one. */
export const MIRROR_SCROLLBACK_LINES = 5000;

/** Headless copy of what a session's terminal shows, kept so a new consumer can be given the exact screen. */
export class ScreenMirror {
    private readonly term: Terminal;
    private readonly serializer = new SerializeAddon();

    constructor(cols: number, rows: number) {
        this.term = new Terminal({ allowProposedApi: true, scrollback: MIRROR_SCROLLBACK_LINES, cols, rows });
        // Same cell widths for wide and emoji characters as the board's xterm.
        this.term.loadAddon(new Unicode11Addon() as never);
        this.term.unicode.activeVersion = "11";
        this.term.loadAddon(this.serializer as never);
    }

    /** Never awaited: the output pump does not depend on the parse. */
    write(data: string): void { this.term.write(data); }

    resize(cols: number, rows: number): void { this.term.resize(cols, rows); }

    /** Marks the boundary now: output written after this call is not in the result (xterm's write queue is FIFO). */
    snapshot(): Promise<string> {
        return new Promise((resolve) => this.term.write("", () => resolve(this.serializer.serialize())));
    }

    dispose(): void { this.term.dispose(); }
}
