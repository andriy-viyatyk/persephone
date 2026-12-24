/** Main-frame side of the Requests view: publishes the rows and carries out the view's commands. */
export class RequestTreeHost {
    #ack = 0;
    #sent = "";
    #off;

    constructor(bridge, model) {
        this.bridge = bridge;
        this.model = model;
    }

    start(state) {
        this.#ack = state.requestTreeAck ?? 0;
        this.#off = this.bridge.state.onChange(next => this.#receive(next));
        this.publish();
        this.#receive(state);
    }

    /** Rows, selection and acknowledgement go out in one merge. No URL, header or body is published. */
    publish() {
        if (!this.#off) return; // not loaded yet
        const { model } = this;
        const patch = {
            requestTree: model.error ? { rows: [], error: true } : {
                error: false,
                rows: model.data.requests.map(({ id, name, method, collection }) => ({ id, name, method, collection })),
            },
            selectedRequestId: model.selectedRequestId || null,
            requestTreeAck: this.#ack,
        };
        const text = JSON.stringify(patch);
        if (text === this.#sent) return;
        this.#sent = text;
        this.bridge.state.merge(patch);
    }

    #receive(state) {
        for (const command of state.requestTreeCommands ?? []) {
            if (command.seq <= this.#ack) continue;
            this.#ack = command.seq; // before the run, so it leaves in the same merge
            this.#run(command);
        }
        this.publish();
    }

    #run(command) {
        const { model } = this;
        switch (command.type) {
            case "select": model.selectRequest(command.id); break;
            case "add": model.addRequest(undefined, command.collection); break;
            case "duplicate": model.duplicateRequest(command.id); break;
            case "delete": model.deleteRequest(command.id); break;
            case "deleteCollection": model.deleteCollection(command.collection); break;
            case "move": model.moveRequest(command.fromId, command.toId, command.collection); break;
        }
    }

    dispose() {
        this.#off?.();
        this.#off = undefined;
    }
}
