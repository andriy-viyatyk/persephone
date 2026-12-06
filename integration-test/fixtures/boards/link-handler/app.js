const CAPABILITY_ID = "test.linkhandler.open";
const URL_PATTERN = /^lhdb:(\/\/)?[A-Za-z0-9_.]+(#[A-Za-z0-9_.-]+)?$/;
const received = [];
const rejected = [];
const settled = new Set();
const output = document.querySelector("[data-testid='received']");

function handle(request) {
    if (!request || request.id !== CAPABILITY_ID || settled.has(request.requestId)) return;
    settled.add(request.requestId);
    const payload = request.payload && typeof request.payload === "object" ? request.payload : {};
    const url = typeof payload.url === "string" ? payload.url : "";
    // The URL and source are untrusted input: validate before acting on them.
    if (!URL_PATTERN.test(url)) {
        rejected.push(url);
        request.reject(new Error("Rejected link"));
        return;
    }
    received.push({ url, source: typeof payload.source === "string" ? payload.source : "" });
    output.textContent = received.map((entry) => entry.url).join(" ");
    request.resolve(null);
}

// The listener is registered late on purpose: a cold page must hold the request until it appears.
setTimeout(() => {
    persephone.intent.onRequest(handle);
    const initial = persephone.intent.get();
    if (initial) handle(initial);
}, 600);

persephone.aiVision.expose({
    aiVision: {
        kind: "LinkHandlerFixture",
        summary: "Records validated link-handler requests.",
        members: [
            { name: "received", kind: "method", summary: "Links accepted so far, in arrival order." },
            { name: "rejected", kind: "method", summary: "Links the board refused." },
        ],
    },
    received: () => received.map((entry) => ({ ...entry })),
    rejected: () => [...rejected],
});
