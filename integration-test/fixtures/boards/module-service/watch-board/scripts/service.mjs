import fs from "node:fs";
import path from "node:path";

const source = path.join(process.env.PERSEPHONE_BOARD_ROOT, "watched-text.txt");
let watches = 0;
let disposed = 0;

persephone.providers.register("test/watched", {
    readBinary() {
        const text = fs.existsSync(source) ? fs.readFileSync(source, "utf8") : "made-up watched text";
        return new TextEncoder().encode(text);
    },
    watch() {
        watches++;
        return () => { disposed++; };
    },
});

persephone.service.onRequest((message) => {
    if (message?.op === "crash") {
        setTimeout(() => process.exit(1), 100);
        return { crashing: true };
    }
    if (message?.op !== "watch-stats") throw new Error(`Unknown fixture operation: ${String(message?.op)}`);
    return { watches, disposed };
});
