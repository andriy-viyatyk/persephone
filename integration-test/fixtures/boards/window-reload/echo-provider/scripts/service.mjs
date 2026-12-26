const events = [];

persephone.capabilities.handle("fixture.reload-echo", "log", () => events);
persephone.service.onOwnerReleased(() => { events.push({ type: "owner-released" }); });
persephone.service.onChannel((channel) => {
    events.push({ type: "open" });
    channel.onClose((reason) => { events.push({ type: "close", code: reason.code }); });
    channel.send({ type: "opened" });
});
