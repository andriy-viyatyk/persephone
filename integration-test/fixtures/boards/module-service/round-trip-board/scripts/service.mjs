const HANDLED_BY = "module-service-fixture";
const ENVIRONMENT_KEYS = [
    "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA",
    "HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "XDG_RUNTIME_DIR",
    "CLAUDE_CONFIG_DIR", "CODEX_HOME", "PATH", "PATHEXT", "SystemRoot",
];

// Writes each piece on its own, so the reader gets chunks that end inside a character.
async function writeSplitOutput() {
    const output = Buffer.from("Привіт 世界 🙂 кінець END\n", "utf8");
    const cuts = [1, ...["世", "界", "🙂"].map((character) => output.indexOf(character) + 1), output.length];
    let start = 0;
    for (const end of cuts) {
        process.stdout.write(output.subarray(start, end));
        start = end;
        await new Promise((resolve) => setTimeout(resolve, 200));
    }
}

persephone.service.onRequest((message) => {
    if (message?.op === "split-output") return writeSplitOutput().then(() => ({ written: true }));
    if (message?.op === "hang") return new Promise(() => {});
    if (message?.op === "identity") return { pid: process.pid };
    if (message?.op === "environment") return {
        boardData: process.env.PERSEPHONE_BOARD_DATA ?? null,
        environment: Object.fromEntries(ENVIRONMENT_KEYS.map((key) => [key, process.env[key] ?? null])),
    };
    if (message?.op !== "echo") throw new Error(`Unknown fixture operation: ${String(message?.op)}`);
    return { op: "echo", value: message.value, handledBy: HANDLED_BY };
});

persephone.service.onChannel((channel, openMessage) => {
    if (openMessage?.op !== "round-trip") {
        channel.close({ code: "rejected", message: "Unknown fixture channel operation." });
        return;
    }
    channel.onMessage((message) => {
        channel.send({ value: `fixture:${String(message?.value)}`, handledBy: HANDLED_BY });
    });
});
