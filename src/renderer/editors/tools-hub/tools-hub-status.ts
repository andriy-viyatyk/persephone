export interface ToolsHubStatusEntry {
    id: string;
    text: string;
    tone: "info" | "warning" | "error";
    name?: string;
    action?: {
        name: string;
        label: string;
        run: () => void;
        disabled?: boolean;
    };
}

/** A view owns one scope; disposing it removes every entry it published. */
export interface ToolsHubStatusScope {
    replace(entries: ToolsHubStatusEntry[]): void;
    dispose(): void;
}

export class ToolsHubStatus {
    private readonly scopes = new Map<symbol, Map<string, ToolsHubStatusEntry>>();
    private readonly listeners = new Set<() => void>();

    createScope(): ToolsHubStatusScope {
        const key = Symbol("hub-status-scope");
        let live = true;
        return {
            replace: (entries) => {
                if (!live) return;
                const next = new Map(entries.filter((entry) => entry.text).map((entry) => [entry.id, entry]));
                const previous = this.scopes.get(key);
                this.scopes.set(key, next);
                if (!previous || !sameEntries([...previous.values()], [...next.values()])) this.notify();
            },
            dispose: () => {
                if (!live) return;
                live = false;
                if (this.scopes.delete(key)) this.notify();
            },
        };
    }

    entries(): ToolsHubStatusEntry[] {
        const priority = { error: 0, warning: 1, info: 2 };
        return [...this.scopes.values()].flatMap((entries) => [...entries.values()])
            .sort((left, right) => priority[left.tone] - priority[right.tone]);
    }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    private notify(): void {
        for (const listener of this.listeners) listener();
    }
}

function sameEntries(left: ToolsHubStatusEntry[], right: ToolsHubStatusEntry[]): boolean {
    return left.length === right.length && left.every((entry, index) => {
        const other = right[index];
        return entry.id === other.id && entry.text === other.text && entry.tone === other.tone
            && entry.name === other.name && entry.action?.name === other.action?.name
            && entry.action?.label === other.action?.label && entry.action?.disabled === other.action?.disabled;
    });
}
