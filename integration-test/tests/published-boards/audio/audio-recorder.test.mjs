import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { holdDownloadDialogs } from "../../helpers/save-dialog.mjs";
import { closePublishedSample, openPublishedBoard, waitForDom } from "../helpers.mjs";

/** Loudest point of the saved MP3, decoded in the board page. */
function decodedPeak(editor, bytes) {
    return editor.evaluate(`async () => {
        const data = Uint8Array.from(atob(${JSON.stringify(bytes.toString("base64"))}), (char) => char.charCodeAt(0));
        const context = new AudioContext({ sampleRate: 48000 });
        try {
            const decoded = await context.decodeAudioData(data.buffer);
            let peak = 0;
            for (const sample of decoded.getChannelData(0)) peak = Math.max(peak, Math.abs(sample));
            return { peak, channels: decoded.numberOfChannels, seconds: decoded.duration };
        } finally { await context.close(); }
    }`);
}

export default [
    // The test microphone plays a tone that peaks at 0.6 of full scale.
    test("a microphone recording is saved at full volume as a 320 kbps stereo MP3", async (ctx) => {
        const target = ctx.fixture("audio-recorder/recording.mp3");
        await mkdir(path.dirname(target), { recursive: true });
        await rm(target, { force: true });
        const handle = await openPublishedBoard(ctx, "audio-recorder");
        const { editor } = handle;
        try {
            await waitForDom(ctx, editor, "!document.getElementById('record').disabled", (ready) => ready === true);
            ctx.expect(await editor.evaluate("document.querySelectorAll('#maximize, #quality').length")).toBe(0);

            await editor.evaluate("document.getElementById('record').click()");
            await waitForDom(ctx, editor, "window.audioRecorder.capturing && window.audioRecorder.duration", (seconds) => seconds > 2);
            await editor.evaluate("document.getElementById('record').click()");
            await waitForDom(ctx, editor, "!document.getElementById('save').disabled", (ready) => ready === true);

            const { gain, seconds } = await editor.evaluate("({ gain: window.audioRecorder.gain(), seconds: window.audioRecorder.duration })");
            ctx.expect(gain > 1.2).toBe(true);

            const dialogs = await holdDownloadDialogs(ctx);
            try {
                // The click waits a moment: a call that is still open when the dialog appears counts as interrupted.
                await editor.evaluate("void setTimeout(() => document.getElementById('save').click(), 200)");
                await ctx.waitFor(() => dialogs.calls(), (calls) => calls.length === 1);
                await dialogs.answer(0, target);
            } finally {
                await dialogs.restore();
            }
            const outcome = await waitForDom(ctx, editor, `({ saved: window.audioRecorder.saved,
                error: document.getElementById("notice").hidden ? "" : document.getElementById("notice-text").textContent })`,
            (value) => value && (value.saved || value.error));
            ctx.expect(outcome).toEqual({ saved: true, error: "" });

            const bytes = await readFile(target);
            const [sync, version, rates, mode] = bytes;
            ctx.expect({ sync, layer3: version & 0xfe, bitrate: rates >> 4, sampleRate: (rates >> 2) & 3 })
                .toEqual({ sync: 0xff, layer3: 0xfa, bitrate: 14, sampleRate: 1 }); // MPEG-1 Layer III, 320 kbps, 48 kHz
            ctx.expect(mode >> 6 !== 3).toBe(true); // 3 is mono

            const decoded = await decodedPeak(editor, bytes);
            ctx.expect(decoded.channels).toBe(2);
            ctx.expect(Math.abs(decoded.seconds - seconds) < 0.2).toBe(true);
            ctx.expect(decoded.peak > 0.8 && decoded.peak <= 1).toBe(true);
        } finally {
            await closePublishedSample(ctx, handle);
        }
    }, { requires: ["launch", "published-board-checkout"] }),
];
