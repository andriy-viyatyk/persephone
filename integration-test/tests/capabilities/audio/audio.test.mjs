import { test } from "../../../lib/context.mjs";
import { closeBoardPage, fixtureBoard, openBoardPage, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";
import { inMain } from "../../helpers/main-script.mjs";

const BOARD = "audio/audio-board";
const CAPTURE_INDICATOR = '[data-name="audio-capture-indicator"]';
const MUTE_INDICATOR = '[data-name="global-mute"]';

async function openFixture(ctx) {
    const root = fixtureBoard(ctx, BOARD);
    await trustFixtureBoard(ctx, root);
    const page = await openBoardPage(ctx, root);
    return { root, page, app: page.editor.app };
}

async function visible(ctx, selector) {
    return ctx.app.window.screen.evaluate(`() => {
        const element = document.querySelector(${JSON.stringify(selector)});
        return Boolean(element && !element.hidden && element.getClientRects().length);
    }`);
}

async function cleanupFixture(ctx, handle) {
    if (!handle) return;
    try { await handle.app.closeAll(); } catch { /* fixture may not have completed initialization */ }
    await ctx.waitFor(() => visible(ctx, CAPTURE_INDICATOR), (value) => value === false);
    await closeBoardPage(ctx, handle.page?.id);
    await untrustBoard(ctx, handle.root);
}

function captureTest(name, run, options = {}) {
    return test(name, run, { ...options, requires: ["launch", ...(options.requires ?? [])] });
}

// Runs a script in the audio window, which exists only while a channel is open (null when there is none).
function inAudioWindow(ctx, code) {
    return inMain(ctx, `
        const contents = electron.webContents.getAllWebContents().find((entry) => entry.getURL().includes("epoch="));
        return contents ? contents.executeJavaScript(${JSON.stringify(code)}) : null;
    `);
}

// Records the tracks the audio window opens from now on, and fails getUserMedia with `failWith` while it is set.
function wrapAudioWindowMedia(ctx) {
    return inAudioWindow(ctx, `(() => {
        const media = navigator.mediaDevices;
        const original = media.getUserMedia;
        window.__testMedia = { tracks: [], failWith: null };
        media.getUserMedia = async (constraints) => {
            const failWith = window.__testMedia.failWith;
            if (failWith) throw new DOMException("Made-up " + failWith, failWith);
            const stream = await original.call(media, constraints);
            window.__testMedia.tracks.push(...stream.getAudioTracks());
            return stream;
        };
        return true;
    })()`);
}

function restoreAudioWindowMedia(ctx) {
    return inAudioWindow(ctx, "delete navigator.mediaDevices.getUserMedia");
}

async function captureClosed(ctx, app, id) {
    return ctx.waitFor(() => app.captureState(id), (state) => state !== null);
}

export default [
    captureTest("a raw capture closes when its microphone is unplugged", async (ctx) => {
        let handle;
        try {
            handle = await openFixture(ctx);
            // Keeps the audio window open while getUserMedia is wrapped.
            const keeper = await handle.app.openCapture({ source: "microphone", quality: "full" });
            await handle.app.readCapture(keeper, 1);
            ctx.expect(await wrapAudioWindowMedia(ctx)).toBe(true);
            const raw = await handle.app.openCapture({ source: "microphone", processing: "raw" });
            await handle.app.readCapture(raw, 1);
            await handle.app.closeCapture(keeper);
            // An unplug: the track ends and fires `ended`. After the answer: the last capture takes the audio window with it,
            // and a script that runs there then never returns.
            const unplugged = await inAudioWindow(ctx, `(() => {
                const { tracks } = window.__testMedia;
                setTimeout(() => { for (const track of tracks) { track.stop(); track.dispatchEvent(new Event("ended")); } }, 0);
                return tracks.length;
            })()`);
            ctx.expect(unplugged).toBe(1);
            ctx.expect(await captureClosed(ctx, handle.app, raw)).toEqual({ code: "handler-closed", message: "Microphone disconnected." });
            await ctx.waitFor(() => visible(ctx, CAPTURE_INDICATOR), (value) => value === false);
            const again = await handle.app.openCapture({ source: "microphone", processing: "raw" });
            ctx.expect((await handle.app.readCapture(again, 1)).count).toBe(1);
        } finally {
            await restoreAudioWindowMedia(ctx);
            await cleanupFixture(ctx, handle);
        }
    }),

    captureTest("a capture that cannot open says what failed", async (ctx) => {
        let handle;
        try {
            handle = await openFixture(ctx);
            const keeper = await handle.app.openCapture({ source: "microphone", quality: "full" });
            await handle.app.readCapture(keeper, 1);
            const outcome = async (options) => {
                const id = await handle.app.openCapture(options);
                const { code } = await captureClosed(ctx, handle.app, id);
                await handle.app.closeCapture(id);
                return code;
            };
            const codes = { unknownDevice: await outcome({ source: "microphone", processing: "raw", deviceId: "us2607-missing" }) };
            ctx.expect(await wrapAudioWindowMedia(ctx)).toBe(true);
            for (const failWith of ["NotFoundError", "NotAllowedError", "NotReadableError"]) {
                await inAudioWindow(ctx, `window.__testMedia.failWith = ${JSON.stringify(failWith)}`);
                codes[failWith] = await outcome({ source: "microphone", processing: "raw" });
            }
            ctx.expect(codes).toEqual({
                unknownDevice: "no-handler",
                NotFoundError: "no-handler",
                NotAllowedError: "permission-denied",
                NotReadableError: "handler-closed",
            });
        } finally {
            await restoreAudioWindowMedia(ctx);
            await cleanupFixture(ctx, handle);
        }
    }),

    captureTest("audio devices list the fake inputs after capture is authorized", async (ctx) => {
        let handle;
        try {
            handle = await openFixture(ctx);
            const headerElements = await ctx.app.ui.elements;
            ctx.expect(headerElements.some((element) => element.name === "audio-capture-indicator")).toBe(true);
            const id = await handle.app.openCapture({ source: "microphone", processing: "raw" });
            await ctx.waitFor(() => visible(ctx, CAPTURE_INDICATOR), Boolean);
            const devices = await handle.app.devices();
            const labels = devices.map((device) => device.label);
            ctx.expect(labels).toContain("Fake Default Audio Input");
            ctx.expect(labels).toContain("Fake Audio Input 1");
            ctx.expect(labels).toContain("Fake Audio Input 2");
            await handle.app.closeCapture(id);
            await ctx.waitFor(() => visible(ctx, CAPTURE_INDICATOR), (value) => value === false);
        } finally {
            await cleanupFixture(ctx, handle);
        }
    }),

    captureTest("default microphone capture delivers documented chunks", async (ctx) => {
        let handle;
        try {
            handle = await openFixture(ctx);
            const id = await handle.app.openCapture({ source: "microphone" });
            await ctx.waitFor(() => visible(ctx, CAPTURE_INDICATOR), Boolean);
            const summary = await handle.app.readCapture(id, 3);
            ctx.expect(summary.count > 0).toBe(true);
            ctx.expect(summary.sizes.every((size) => size === 6400)).toBe(true);
            ctx.expect(summary.sampleRates.every((rate) => rate === 16000)).toBe(true);
            ctx.expect(summary.oneEpoch).toBe(true);
            ctx.expect(summary.increasingTime).toBe(true);
            ctx.expect(summary.validEpoch).toBe(true);
            await handle.app.closeCapture(id);
            await ctx.waitFor(() => visible(ctx, CAPTURE_INDICATOR), (value) => value === false);
        } finally {
            await cleanupFixture(ctx, handle);
        }
    }),

    captureTest("full-quality microphone capture delivers 48 kHz stereo PCM", async (ctx) => {
        let handle;
        try {
            handle = await openFixture(ctx);
            const id = await handle.app.openCapture({ source: "microphone", quality: "full" });
            await ctx.waitFor(() => visible(ctx, CAPTURE_INDICATOR), Boolean);
            const summary = await handle.app.readCapture(id, 3);
            ctx.expect(summary.count).toBe(3);
            ctx.expect(summary.sizes.every((size) => size === 38400)).toBe(true);
            ctx.expect(summary.sampleRates.every((rate) => rate === 48000)).toBe(true);
            ctx.expect(summary.channels.every((channels) => channels === 2)).toBe(true);
            ctx.expect(summary.exactTimeSteps).toBe(true);
            ctx.expect(summary.oneEpoch).toBe(true);
            ctx.expect(summary.increasingTime).toBe(true);
            await handle.app.closeCapture(id);
            await ctx.waitFor(() => visible(ctx, CAPTURE_INDICATOR), (value) => value === false);
        } finally {
            await cleanupFixture(ctx, handle);
        }
    }),

    captureTest("raw microphone capture contains non-silent PCM", async (ctx) => {
        let handle;
        try {
            handle = await openFixture(ctx);
            const id = await handle.app.openCapture({ source: "microphone", processing: "raw" });
            await ctx.waitFor(() => visible(ctx, CAPTURE_INDICATOR), Boolean);
            const summary = await handle.app.readCapture(id, 3);
            ctx.expect(summary.rms > 0).toBe(true);
            ctx.expect(summary.sizes.every((size) => size === 6400)).toBe(true);
            ctx.expect(summary.validEpoch).toBe(true);
            await handle.app.closeCapture(id);
            await ctx.waitFor(() => visible(ctx, CAPTURE_INDICATOR), (value) => value === false);
        } finally {
            await cleanupFixture(ctx, handle);
        }
    }),

    captureTest("same-key raw consumers keep the source alive independently", async (ctx) => {
        let handle;
        try {
            handle = await openFixture(ctx);
            const first = await handle.app.openCapture({ source: "microphone", processing: "raw" });
            const second = await handle.app.openCapture({ source: "microphone", processing: "raw" });
            await ctx.waitFor(() => visible(ctx, CAPTURE_INDICATOR), Boolean);
            await handle.app.readCapture(first, 2);
            await handle.app.closeCapture(first);
            const remaining = await handle.app.readCapture(second, 1);
            ctx.expect(remaining.count).toBe(1);
            ctx.expect(remaining.sizes).toEqual([6400]);
            await ctx.waitFor(() => visible(ctx, CAPTURE_INDICATOR), Boolean);
            await handle.app.closeCapture(second);
            await ctx.waitFor(() => visible(ctx, CAPTURE_INDICATOR), (value) => value === false);
        } finally {
            await cleanupFixture(ctx, handle);
        }
    }),

    captureTest("invalid capture options are rejected with the documented code", async (ctx) => {
        let handle;
        try {
            handle = await openFixture(ctx);
            const outcomes = await Promise.all([
                handle.app.invalidCapture({ source: "invalid" }),
                handle.app.invalidCapture({ source: "microphone", deviceId: "" }),
                handle.app.invalidCapture({ source: "microphone", processing: "raw", echoCancel: true }),
                handle.app.invalidCapture({ source: "computer", deviceId: "fake-device" }),
                handle.app.invalidCapture({ source: "computer", cancelComputerAudio: true }),
                handle.app.invalidCapture({ source: "microphone", quality: "full", processing: "raw" }),
                handle.app.invalidCapture({ source: "microphone", quality: "full", echoCancel: false }),
                handle.app.invalidCapture({ source: "microphone", quality: "full", cancelComputerAudio: false }),
                handle.app.invalidCapture({ source: "computer", quality: "full", deviceId: "fake-device" }),
            ]);
            ctx.expect(outcomes).toEqual(Array(9).fill("rejected"));
        } finally {
            await cleanupFixture(ctx, handle);
        }
    }),

    captureTest("a capture restarted while the first one is still opening delivers audio", async (ctx) => {
        let handle;
        try {
            handle = await openFixture(ctx);
            const abandoned = await handle.app.openCapture({ source: "microphone", quality: "full" });
            await handle.app.closeCapture(abandoned);
            const second = await handle.app.openCapture({ source: "microphone", quality: "full" });
            const summary = await handle.app.readCapture(second, 2);
            ctx.expect(summary.count).toBe(2);
            ctx.expect(summary.sampleRates.every((rate) => rate === 48000)).toBe(true);
            await handle.app.closeCapture(second);
            await ctx.waitFor(() => visible(ctx, CAPTURE_INDICATOR), (value) => value === false);
        } finally {
            await cleanupFixture(ctx, handle);
        }
    }),

    captureTest("speech and full-quality microphone consumers run concurrently", async (ctx) => {
        let handle;
        try {
            handle = await openFixture(ctx);
            const speech = await handle.app.openCapture({ source: "microphone" });
            const full = await handle.app.openCapture({ source: "microphone", quality: "full" });
            await ctx.waitFor(() => visible(ctx, CAPTURE_INDICATOR), Boolean);
            const [speechSummary, fullSummary] = await Promise.all([
                handle.app.readCapture(speech, 2),
                handle.app.readCapture(full, 2),
            ]);
            ctx.expect(speechSummary.sizes.every((size) => size === 6400)).toBe(true);
            ctx.expect(speechSummary.sampleRates.every((rate) => rate === 16000)).toBe(true);
            ctx.expect(fullSummary.sizes.every((size) => size === 38400)).toBe(true);
            ctx.expect(fullSummary.sampleRates.every((rate) => rate === 48000)).toBe(true);
            ctx.expect(fullSummary.channels.every((channels) => channels === 2)).toBe(true);
            await handle.app.closeCapture(speech);
            const fullStillActive = await handle.app.readCapture(full, 1);
            ctx.expect(fullStillActive.sampleRates).toEqual([48000]);
            await handle.app.closeCapture(full);
            await ctx.waitFor(() => visible(ctx, CAPTURE_INDICATOR), (value) => value === false);
        } finally {
            await cleanupFixture(ctx, handle);
        }
    }),

    captureTest("Linux cancellation reports no-handler and its reason in settings help", async (ctx) => {
        let handle;
        try {
            handle = await openFixture(ctx);
            const outcome = await handle.app.invalidCapture({ source: "microphone", cancelComputerAudio: true });
            ctx.expect(outcome).toBe("no-handler");

            const reason = "Computer-audio cancellation is unavailable on Linux because its echo tuning has not been verified.";
            const sections = await ctx.call("settings.sections");
            const microphoneSection = sections.find((section) => section.id === "microphone-audio");
            ctx.expect(microphoneSection?.description).toContain(reason);

            await ctx.call("settings.highlight", ["microphone.clean"]);
            const visibleReason = await ctx.waitFor(
                () => ctx.app.window.screen.evaluate(`() => document.querySelector('[data-name="settings-section-microphone-audio"]')?.textContent ?? ""`),
                (value) => value.includes(reason),
            );
            ctx.expect(visibleReason).toContain(reason);

        } finally {
            await cleanupFixture(ctx, handle);
        }
    }, { requires: ["linux"] }),

    captureTest("computer capture delivers the fake loopback fixture", async (ctx) => {
        let handle;
        try {
            handle = await openFixture(ctx);
            const id = await handle.app.openCapture({ source: "computer" });
            await ctx.waitFor(() => visible(ctx, CAPTURE_INDICATOR), Boolean);
            const summary = await handle.app.readCapture(id, 2);
            ctx.expect(summary.count > 0).toBe(true);
            ctx.expect(summary.sizes.every((size) => size === 6400)).toBe(true);
            ctx.expect(summary.validEpoch).toBe(true);
            ctx.expect(summary.increasingTime).toBe(true);
            ctx.expect(summary.sampleRates.every((rate) => rate === 16000)).toBe(true);
            ctx.expect(summary.oneEpoch).toBe(true);
            ctx.expect(summary.validEpoch).toBe(true);
            ctx.expect(summary.increasingTime).toBe(true);
            await handle.app.closeCapture(id);
            await ctx.waitFor(() => visible(ctx, CAPTURE_INDICATOR), (value) => value === false);
        } finally {
            await cleanupFixture(ctx, handle);
        }
    }),

    captureTest("microphone capture with computer-audio cancellation delivers chunks", async (ctx) => {
        let handle;
        try {
            handle = await openFixture(ctx);
            const id = await handle.app.openCapture({ source: "microphone", cancelComputerAudio: true });
            await ctx.waitFor(() => visible(ctx, CAPTURE_INDICATOR), Boolean);
            const summary = await handle.app.readCapture(id, 3);
            ctx.expect(summary.count > 0).toBe(true);
            // A discontinuity (the loopback reference starting) flushes a shorter chunk; full chunks are 6,400 bytes.
            ctx.expect(summary.sizes.every((size) => size > 0 && size <= 6400 && size % 2 === 0)).toBe(true);
            ctx.expect(summary.sizes.includes(6400)).toBe(true);
            await handle.app.closeCapture(id);
            await ctx.waitFor(() => visible(ctx, CAPTURE_INDICATOR), (value) => value === false);
        } finally {
            await cleanupFixture(ctx, handle);
        }
    }, { requires: ["windows"] }),

    captureTest("playback completes and malformed playback is rejected", async (ctx) => {
        let handle;
        try {
            handle = await openFixture(ctx);
            const result = await handle.app.play("end");
            ctx.expect(result.type).toBe("ended");
            ctx.expect(result.status).toBe("finished");
            const badRate = await handle.app.invalidPlayback({ sampleRate: 7999 }, { type: "end" });
            const badPcm = await handle.app.invalidPlayback({ sampleRate: 16000 }, {
                type: "chunk", bytes: [0, 0, 192, 127], // one float32 NaN
            });
            ctx.expect(badRate).toBe("rejected");
            ctx.expect(badPcm).toBe("rejected");
        } finally {
            await cleanupFixture(ctx, handle);
        }
    }),

    captureTest("playback stop reports stopped", async (ctx) => {
        let handle;
        try {
            handle = await openFixture(ctx);
            const result = await handle.app.play("stop");
            ctx.expect(result.type).toBe("ended");
            ctx.expect(result.status).toBe("stopped");
        } finally {
            await cleanupFixture(ctx, handle);
        }
    }),

    captureTest("mute lease updates the global indicator and releases idempotently", async (ctx) => {
        let handle;
        try {
            handle = await openFixture(ctx);
            await handle.app.openMuteLease();
            await ctx.waitFor(() => ctx.app.window.getGlobalMuteSnapshot(), (snapshot) => snapshot.active);
            await ctx.waitFor(() => visible(ctx, MUTE_INDICATOR), Boolean);
            await handle.app.releaseMuteLease();
            await ctx.waitFor(() => ctx.app.window.getGlobalMuteSnapshot(), (snapshot) => !snapshot.active);
            await ctx.waitFor(() => visible(ctx, MUTE_INDICATOR), (value) => value === false);
        } finally {
            await cleanupFixture(ctx, handle);
        }
    }),

    captureTest("global mute header action releases all fixture leases", async (ctx) => {
        let handle;
        try {
            handle = await openFixture(ctx);
            await handle.app.openMuteLease();
            await ctx.waitFor(() => ctx.app.window.getGlobalMuteSnapshot(), (snapshot) => snapshot.active);
            await ctx.waitFor(() => visible(ctx, MUTE_INDICATOR), Boolean);
            await ctx.app.window.screen.click(MUTE_INDICATOR);
            await ctx.waitFor(() => ctx.app.window.getGlobalMuteSnapshot(), (snapshot) => !snapshot.active);
            await ctx.waitFor(() => visible(ctx, MUTE_INDICATOR), (value) => value === false);
        } finally {
            await cleanupFixture(ctx, handle);
        }
    }),
];
