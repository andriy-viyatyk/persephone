const CAPABILITY_ID = "test.linkhandler.open";
const received = [];
const settled = new Set();

function handle(request) {
    if (!request || request.id !== CAPABILITY_ID || settled.has(request.requestId)) return;
    settled.add(request.requestId);
    const payload = request.payload && typeof request.payload === "object" ? request.payload : {};
    received.push({ url: typeof payload.url === "string" ? payload.url : "" });
    request.resolve(null);
}
persephone.intent.onRequest(handle);
const initial = persephone.intent.get();
if (initial) handle(initial);

persephone.aiVision.expose({
    aiVision: {
        kind: "LinkSourceFixture",
        summary: "Sends links to other boards and records links it receives itself.",
        members: [
            { name: "received", kind: "method", summary: "Links delivered to this board's own handler." },
            { name: "openLink", kind: "method", summary: "Call persephone.openRawLink and return ok or the error message." },
        ],
    },
    received: () => received.map((entry) => ({ ...entry })),
    async openLink(url) {
        try { await persephone.openRawLink(url); return "ok"; } catch (error) { return `error: ${error?.message ?? error}`; }
    },
});
