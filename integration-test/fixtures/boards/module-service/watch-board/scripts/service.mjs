let watches = 0;
let disposed = 0;

persephone.providers.register("test/watched", {
    readBinary() {
        return new TextEncoder().encode("made-up watched text");
    },
    watch() {
        watches++;
        return () => { disposed++; };
    },
});

persephone.service.onRequest((message) => {
    if (message?.op !== "watch-stats") throw new Error(`Unknown fixture operation: ${String(message?.op)}`);
    return { watches, disposed };
});
