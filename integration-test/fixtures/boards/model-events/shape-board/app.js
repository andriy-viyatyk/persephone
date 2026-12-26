const members = [{ name: "grow", kind: "method", signature: "grow()", summary: "Add one member to this model and publish the new shape." }];
let remote;

const model = {
    aiVision: {
        kind: "ShapeFixture",
        summary: "A model whose shape changes on request.",
        get members() { return [...members]; },
    },
    grow() {
        const name = `extra${members.length}`;
        model[name] = members.length;
        members.push({ name, kind: "property", summary: "Added by grow()." });
        remote.refresh();
        return name;
    },
};

remote = persephone.aiVision.expose(model);
