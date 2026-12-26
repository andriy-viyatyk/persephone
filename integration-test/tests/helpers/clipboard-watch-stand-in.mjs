import { inMain } from "./main-script.mjs";

// The clipboard history watcher of the test app, replaced inside its main process. Only usable on top of
// clipboard-stand-in.mjs: nothing here may reach the real clipboard.

const METHODS = ["read", "readText", "write", "writeText", "clear"];

/**
 * Replace the watcher process. Install after the clipboard stand-in and while history is off. Throws when a
 * clipboard function is not the stand-in's or `spawn` was not replaced.
 */
export function installWatchStandIn(ctx) {
    return inMain(ctx, `
        if (globalThis.__clipboardWatch) throw new Error("The watcher stand-in is already installed.");
        // The object the bundled app code calls, read through Node's own require.
        const appClipboard = process.mainModule.require("electron").clipboard;
        const fakes = globalThis.__clipboardStandIn?.fakes;
        for (const name of ${JSON.stringify(METHODS)}) {
            if (!fakes || appClipboard[name] !== fakes[name] || electron.clipboard[name] !== fakes[name]) {
                throw new Error("electron.clipboard." + name + " is not replaced.");
            }
        }
        const { EventEmitter } = process.getBuiltinModule("events");
        const { PassThrough, Writable } = process.getBuiltinModule("stream");
        const childProcess = process.getBuiltinModule("child_process");
        const state = globalThis.__clipboardWatch = {
            spawn: childProcess.spawn, child: null, closed: true, sequence: 0, emitted: null,
        };

        childProcess.spawn = function (file, args, options) {
            if (args?.[0] !== "clipboard-watch") return state.spawn.call(this, file, args, options);
            const child = new EventEmitter();
            const close = () => {
                if (state.closed) return;
                state.closed = true;
                process.nextTick(() => { child.emit("exit", 0); child.emit("close", 0); });
            };
            child.stdout = new PassThrough();
            child.stderr = new PassThrough();
            child.stdin = new Writable({
                write(chunk, encoding, done) {
                    for (const line of String(chunk).split("\\n")) {
                        // Never within the write: the app counts a ping only after writing it.
                        if (line.trim()) {
                            setImmediate(() => child.stdout.write(JSON.stringify(
                                { type: "pong", sequence: state.sequence, lastEmittedSequence: state.emitted }) + "\\n"));
                        }
                    }
                    done();
                },
                final(done) { close(); done(); },
            });
            child.kill = () => { close(); return true; };
            state.child = child;
            state.closed = false;
            setImmediate(() => child.stdout.write("clipboard-watch: ready\\n"));
            return child;
        };
        if (childProcess.spawn === state.spawn) throw new Error("spawn is not replaced.");
        return true;
    `);
}

/** True when the app started the stand-in, not the real watcher. */
export function watchStandInStarted(ctx) {
    return inMain(ctx, "return Boolean(globalThis.__clipboardWatch?.child) && !globalThis.__clipboardWatch.closed;");
}

/** A page of the app copied `text`: put it on the stand-in clipboard and report it as the watcher does. */
export function sendCopy(ctx, text) {
    return inMain(ctx, `
        const state = globalThis.__clipboardWatch;
        if (!state?.child || state.closed) throw new Error("The watcher stand-in is not running.");
        state.sequence += 1;
        state.emitted = state.sequence;
        globalThis.__clipboardStandIn.put({ "text/plain": new Blob([${JSON.stringify(text)}], { type: "text/plain" }) });
        state.child.stdout.write(JSON.stringify({
            type: "clipboard-change", sequence: state.sequence, timestampMs: Date.now(),
            formats: [{ id: 13, name: null }],
            exclusion: {
                excludeClipboardContentFromMonitorProcessing: false,
                canIncludeInClipboardHistory: { present: false, value: null },
                ownerPid: process.pid, ownerTrusted: true, inspectionFailed: false, excluded: false,
            },
            files: null,
        }) + "\\n");
        return true;
    `);
}

/** Put `spawn` back. History must be off first: a running capture may still read the clipboard. */
export async function removeWatchStandIn(ctx) {
    if (!(await inMain(ctx, "return Boolean(globalThis.__clipboardWatch);"))) return;
    await ctx.waitFor((c) => inMain(c, "return globalThis.__clipboardWatch.closed;"), Boolean);
    await inMain(ctx, `
        const state = globalThis.__clipboardWatch;
        process.getBuiltinModule("child_process").spawn = state.spawn;
        delete globalThis.__clipboardWatch;
        return true;
    `);
}
