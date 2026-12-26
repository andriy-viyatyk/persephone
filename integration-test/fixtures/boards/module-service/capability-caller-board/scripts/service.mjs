persephone.capabilities.handle("test.invocation.probe", "hang", () => new Promise(() => {}));

persephone.capabilities.handle("test.invocation.probe", "recurse", async () => {
    const probe = await persephone.getCapability("test.invocation.probe");
    try {
        await probe.recurse();
        return { code: "none" };
    } catch (error) {
        return { code: error.code };
    }
});

persephone.service.onRequest(async (message) => {
    if (message?.op !== "open-text") throw new Error(`Unknown fixture operation: ${String(message?.op)}`);
    try {
        const text = await persephone.getCapability("text.open");
        return { ok: true, value: await text.open(message.payload) };
    } catch (error) {
        return { ok: false, code: error.code, message: error.message };
    }
});
