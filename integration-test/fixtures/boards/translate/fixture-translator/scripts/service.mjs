const FAILURE_SENTINEL = "Fixture translation failure sentinel";
const REMOVED_SENTINEL = "Fixture model removed sentinel";
const NOT_READY_SENTINEL = "Fixture not ready sentinel";
let modelRemoved = false;
let removedOnce = false;
let notReadyAttempts = 0;

function finish(channel, message) {
    channel.send(message);
    channel.close();
}

persephone.service.onChannel((channel, openMessage) => {
    if (openMessage?.type === "describe") {
        finish(channel, {
            type: "description",
            engine: "Offline Fixture",
            model: "Deterministic text",
            pairs: [
                { from: "es", to: "en", installed: !modelRemoved, sizeBytes: modelRemoved ? 1000000 : 0 },
                { from: "en", to: "es", installed: true, sizeBytes: 0 },
            ],
            features: ["detect", "html"],
        });
        return;
    }

    if (openMessage?.type === "detect") {
        finish(channel, {
            type: "detection",
            language: "es",
            confidence: "high",
            sampleChars: Array.from(openMessage.text ?? "").length,
            candidates: [{ language: "es", score: 1 }],
        });
        return;
    }

    if (openMessage?.type === "translate") {
        if (openMessage.items?.some((item) => item.text.includes(FAILURE_SENTINEL))) {
            finish(channel, { type: "error", code: "engine-failed", message: "Fixture translation failed." });
            return;
        }
        if (openMessage.items?.some((item) => item.text.includes(NOT_READY_SENTINEL))) {
            notReadyAttempts++;
            finish(channel, { type: "error", code: "not-ready", message: `Fixture not ready (attempt ${notReadyAttempts})` });
            return;
        }
        if (!removedOnce && openMessage.items?.some((item) => item.text.includes(REMOVED_SENTINEL))) {
            removedOnce = true;
            modelRemoved = true;
            finish(channel, { type: "error", code: "not-ready", message: "Fixture model is not installed." });
            return;
        }
        finish(channel, {
            type: "result",
            id: openMessage.id,
            items: openMessage.items.map((item) => ({
                key: item.key,
                ok: true,
                text: `Fixture translation: ${item.text}`,
            })),
        });
        return;
    }

    if (openMessage?.type === "download") {
        modelRemoved = false;
        finish(channel, { type: "download-result", from: openMessage.from, to: openMessage.to, installed: true });
        return;
    }

    channel.close({ code: "unsupported-operation", message: "Unsupported fixture translation operation." });
});
