const CAPABILITY_ID = "test.linkhold.open";
const received = [];
const held = new Map();
const seen = new Set();

function handle(request) {
    if (!request || request.id !== CAPABILITY_ID || seen.has(request.requestId)) return;
    seen.add(request.requestId);
    const url = typeof request.payload?.url === "string" ? request.payload.url : "";
    received.push(url);
    if (url.startsWith("lhhold://wait.")) held.set(url, request);
    else request.resolve(url);
}

persephone.intent.onRequest(handle);
handle(persephone.intent.get());

persephone.aiVision.expose({
    aiVision: {
        kind: "LinkHoldFixture",
        summary: "Records requests and answers the kept ones on demand.",
        members: [
            { name: "received", kind: "method", summary: "URLs received, in arrival order." },
            { name: "release", kind: "method", summary: "Answer a kept request: release(url, discardPage)." },
        ],
    },
    received: () => [...received],
    release: (url, discardPage) => {
        const request = held.get(url);
        if (!request) return false;
        held.delete(url);
        // Settled after this answer: a discarded page would take the answer with it.
        setTimeout(() => request.resolve(url, { discardPage: discardPage === true }), 0);
        return true;
    },
});
