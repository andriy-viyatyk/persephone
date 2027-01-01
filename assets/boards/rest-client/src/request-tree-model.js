/**
 * The Requests view's model: it draws what the main frame publishes and sends commands back.
 * A command stays in the list until the main frame acknowledges it.
 */
export class RequestTreeModel {
    loaded = false;
    error = false;
    selectedRequestId = "";
    data = { requests: [] };
    /** Names of the collections that the user has closed, from the last time. */
    collapsedCollections = [];
    #outbox = [];
    #seq = 0;
    #shown = "";
    #listeners = new Set();

    constructor(bridge) {
        this.bridge = bridge;
    }

    subscribe(listener) {
        this.#listeners.add(listener);
        return () => this.#listeners.delete(listener);
    }

    async load() {
        this.bridge.state.onChange(state => this.#apply(state));
        this.#apply(await this.bridge.state.get());
    }

    #apply(state) {
        if (!state.requestTree) return;
        const ack = state.requestTreeAck ?? 0;
        if (!this.loaded) {
            this.#outbox = state.requestTreeCommands ?? [];
            this.#seq = Math.max(ack, ...this.#outbox.map(command => command.seq));
            this.collapsedCollections = state.collapsedCollections ?? [];
        }
        this.#outbox = this.#outbox.filter(command => command.seq > ack);
        const shown = JSON.stringify([state.requestTree, state.selectedRequestId]);
        if (shown === this.#shown) return; // its own command writes must not redraw
        this.#shown = shown;
        this.data = { requests: state.requestTree.rows };
        this.error = state.requestTree.error;
        // A selection that the main frame has not carried out yet is newer than what it says.
        const selecting = this.#outbox.findLast(command => command.type === "select");
        this.selectedRequestId = selecting?.id ?? state.selectedRequestId ?? "";
        this.loaded = true;
        for (const listener of this.#listeners) listener(this);
    }

    #send(command) {
        this.#outbox = [...this.#outbox, { ...command, seq: ++this.#seq }];
        this.bridge.state.merge({ requestTreeCommands: this.#outbox });
    }

    saveCollapsed(collections) { this.bridge.state.merge({ collapsedCollections: collections }); }
    selectRequest(id) { this.#send({ type: "select", id }); }
    addRequest(name, collection) { this.#send({ type: "add", ...(collection === undefined ? {} : { collection }) }); }
    duplicateRequest(id) { this.#send({ type: "duplicate", id }); }
    deleteRequest(id) { this.#send({ type: "delete", id }); }
    deleteCollection(collection) { this.#send({ type: "deleteCollection", collection }); }
    moveRequest(fromId, toId, collection) { this.#send({ type: "move", fromId, toId, collection }); }
}
