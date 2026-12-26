import type { IAiChild, IAiMember, IAiVisionDescriptor } from "ai-vision";
import type { CapabilityClientOptions, CapabilityProvider } from "../../../../ipc/capability-bus-channels";
import { api } from "../../../../ipc/renderer/api";
import { createCapabilityProxy } from "../../../../shared/capability-client";
import { codedError } from "../../../../shared/coded-error";
import { childSegment, isPathIdentifier } from "../../../../shared/ai-vision-path";

const CAPABILITIES_MEMBERS: readonly IAiMember[] = [
    { name: "list", kind: "method", signature: "list()", summary: "All registrations (legacy discovery view)." },
    { name: "handlers", kind: "method", signature: "handlers(id, filter?: { mime, representation })", summary: "Candidates for one capability id (legacy discovery view)." },
];

function unwrap<T>(result: import("../../../../ipc/capability-bus-channels").CapabilityClientResult<T>): T {
    if ("error" in result) throw codedError(result.error.code, result.error.message);
    return result.value;
}

function providerLabel(provider: CapabilityProvider): string {
    return `${provider.name}${provider.title ? ` (${provider.title})` : ""}`;
}

function agentProvider(provider: CapabilityProvider): CapabilityProvider {
    return { ...provider, methods: Object.fromEntries(Object.entries(provider.methods).filter(([, method]) => method.agent)) };
}

function agentMethodList(provider: CapabilityProvider): string {
    const names = Object.entries(provider.methods).filter(([, method]) => method.agent && method.kind !== "channel").map(([name]) => name);
    return names.length ? names.join(", ") : "channels only (not callable by agents)";
}

function methodSignature(name: string, method: CapabilityProvider["methods"][string]): string {
    return `${name}(${method.args.map((argument) => `${argument.name}${argument.optional ? "?" : ""}: ${argument.type}`).join(", ")})`;
}

function methodHelp(method: CapabilityProvider["methods"][string]): string | undefined {
    if (method.kind === "channel") return undefined;
    // An agent `open` settles as `{ pageId?, result }`; the manifest's `returns` describes `result` only.
    const returns = method.kind === "open"
        ? `Returns { pageId?, result: ${method.returns ?? "unspecified"} }. `
        : method.returns ? `Returns ${method.returns}. ` : "";
    return `${returns}Timeout ${method.timeoutMs} ms.`;
}

class CapabilityProvidersNode {
    constructor(private readonly id: string, private readonly providers: readonly CapabilityProvider[]) {}

    async index(key: string | number): Promise<CapabilityNode | undefined> {
        if (typeof key !== "string") return undefined;
        const match = this.providers.find((provider) => provider.provider === key || provider.name === key);
        if (!match) {
            const known = this.providers.map((provider) => provider.name || provider.provider).join(", ");
            throw codedError("no-handler", `No agent-visible provider "${key}" for ${this.id}. Providers: ${known || "none"}.`);
        }
        const selected = unwrap(await api.capabilityGet(this.id, { provider: key, asAgent: true }));
        return selected ? new CapabilityNode(this.id, [match], agentProvider(selected), key) : undefined;
    }

    children(): readonly IAiChild[] {
        return this.providers.map((provider) => ({
            segment: `[${JSON.stringify(provider.name)}]`,
            kind: "CapabilityProvider",
            summary: `${provider.name} — key ${provider.provider}, v${provider.version}${provider.title ? ` (${provider.title})` : ""}`,
        }));
    }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "CapabilityProviders",
            summary: `Agent-visible providers for ${this.id}.`,
            members: [],
            children: () => this.children(),
            index: (key) => this.index(key),
            help: "Index by provider key or name to pin it for one call; preferences are unchanged.",
            summarize: () => ({ id: this.id, providers: this.providers.map(({ provider, name, title, version }) => ({ provider, name, title, version })) }),
        };
    }
}

class CapabilityNode {
    constructor(
        private readonly id: string,
        private readonly eligible: readonly CapabilityProvider[],
        private readonly selected: CapabilityProvider,
        private readonly pinnedProvider?: string,
    ) {}

    private options(): CapabilityClientOptions {
        return { asAgent: true, ...(this.pinnedProvider ? { provider: this.pinnedProvider } : {}) };
    }

    private async invoke(method: string, args: unknown[]): Promise<unknown> {
        const resolvedProvider = unwrap(await api.capabilityGet(this.id, this.options()));
        if (!resolvedProvider || !resolvedProvider.methods[method]) throw codedError("no-handler", `Capability method "${this.id}.${method}" has no agent-visible handler.`);
        if (!resolvedProvider.methods[method].agent) throw codedError("permission-denied", `Capability permission denied for hidden agent method "${this.id}.${method}".`);
        const provider = agentProvider(resolvedProvider);
        if (provider.methods[method].kind === "channel") {
            throw codedError("permission-denied", `Capability method "${this.id}.${method}" is a channel and cannot be called by agents; open a channel through its supported client API.`);
        }
        const key = { id: provider.id, version: provider.version, provider: provider.provider, handlerKey: provider.handlerKey };
        const proxy = createCapabilityProxy(provider, async (name, positionalArgs) => unwrap(await api.capabilityInvoke({
            requestId: crypto.randomUUID(), key, method: name, args: positionalArgs, asAgent: true,
        })));
        const callable = proxy[method];
        if (typeof callable !== "function") throw codedError("no-handler", `Capability method "${this.id}.${method}" is unavailable.`);
        return callable(...args);
    }

    private methodMembers(): IAiMember[] {
        return Object.entries(this.selected.methods).map(([name, method]) => ({
            name,
            kind: "method" as const,
            // ai-vision writes a member into a path after a dot; such a name is listed as a live child only.
            ...(isPathIdentifier(name) ? {} : { hidden: true }),
            signature: methodSignature(name, method),
            summary: method.kind === "channel" ? `${method.summary} (channel: not callable by agents)` : method.summary,
            help: methodHelp(method),
        }));
    }

    private children(): readonly IAiChild[] {
        return [
            ...this.methodMembers().map((method) => ({ segment: childSegment(method.name), kind: method.kind === "method" ? "CapabilityMethod" : "CapabilityProperty", summary: method.summary })),
            ...(this.pinnedProvider === undefined
                ? [{ segment: ".providers", kind: "CapabilityProviders", summary: "Pin one provider for a call." }]
                : []),
        ];
    }

    private help(): string {
        const entries = this.eligible.map((candidate) => `${candidate.name} (key ${candidate.provider}, v${candidate.version})`);
        const pinned = this.pinnedProvider === undefined ? "" : " Pinned for this call; preferences are unchanged.";
        return `Providers: ${entries.join("; ") || "(none)"}. Return shape and timeout: <method>.$help.${pinned}`;
    }

    provide(name: string): { value: unknown } | undefined {
        if (!this.selected.methods[name]) return undefined;
        return { value: (...args: unknown[]) => this.invoke(name, args) };
    }

    /** Only the unpinned node has providers to choose from; a pinned one would repeat its path without end. */
    get providers(): CapabilityProvidersNode {
        if (this.pinnedProvider !== undefined) {
            throw new Error(`Provider ${JSON.stringify(this.pinnedProvider)} is already pinned, so it has no ".providers". `
                + `Drop the second ".providers[…]" and call the method on this path; `
                + `capabilities[${JSON.stringify(this.id)}].providers["<name>"] pins another one.`);
        }
        return new CapabilityProvidersNode(this.id, this.eligible);
    }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "Capability",
            summary: `${this.id} v${this.selected.version}, selected ${providerLabel(this.selected)}.`,
            members: this.methodMembers().concat({
                name: "providers",
                kind: "property",
                // Hidden, not absent, on a pinned node: the path still resolves and the getter says what to do.
                ...(this.pinnedProvider === undefined ? { node: true } : { hidden: true }),
                summary: "Pin one eligible provider for a call; preferences are unchanged.",
            }),
            children: () => this.children(),
            provide: (name) => this.provide(name),
            help: (): string => this.help(),
            summarize: () => ({ id: this.id, version: this.selected.version, selectedProvider: this.selected.name, methods: Object.keys(this.selected.methods) }),
        };
    }
}

class AgentCapabilitiesNode {
    private snapshot: CapabilityProvider[] = [];
    private selected = new Map<string, CapabilityProvider>();

    constructor() {
        api.onCapabilityIndexChanged(() => { void this.refresh().catch((): void => undefined); });
    }

    async refresh(): Promise<void> {
        this.snapshot = unwrap(await api.capabilityList(true)).map(agentProvider);
        const ids = [...new Set(this.snapshot.map((provider) => provider.id))];
        const resolved = await Promise.all(ids.map(async (id) => [id, unwrap(await api.capabilityGet(id, { asAgent: true }))] as const));
        this.selected = new Map(resolved.flatMap(([id, provider]) => provider ? [[id, provider] as const] : []));
    }

    async index(key: string | number): Promise<CapabilityNode | undefined> {
        if (typeof key !== "string") return undefined;
        const providers = unwrap(await api.capabilityProviders(key, true));
        if (!providers.length) {
            throw codedError("no-handler", `No agent-visible capability "${key}". Call capabilities.$help for the list.`);
        }
        const selected = unwrap(await api.capabilityGet(key, { asAgent: true }));
        return selected ? new CapabilityNode(key, providers, agentProvider(selected)) : undefined;
    }

    async children(): Promise<readonly IAiChild[]> {
        await this.refresh();
        return [...new Set(this.snapshot.map((provider) => provider.id))].map((id) => {
            const provider = this.selected.get(id);
            return {
                segment: `[${JSON.stringify(id)}]`,
                kind: "Capability",
                summary: provider ? `${provider.title ? `${provider.title} (${provider.name})` : provider.name}: ${agentMethodList(provider)}` : id,
            };
        });
    }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "Capabilities",
            summary: "Live agent-visible capability registry.",
            members: CAPABILITIES_MEMBERS,
            children: () => this.children(),
            index: (key) => this.index(key),
            help: 'Open one with capabilities["<id>"].$help and call capabilities["<id>"].<method>(...). Not here: registered scripts (tools), open board models (pages[i].editor.app).',
            summarize: () => ({ kind: "Capabilities", ids: [...new Set(this.snapshot.map((provider) => provider.id))] }),
        };
    }
}

const agentCapabilitiesNode = new AgentCapabilitiesNode();
void agentCapabilitiesNode.refresh().catch((): void => undefined);

export function describeCapabilities(_instance: unknown): IAiVisionDescriptor {
    return {
        ...agentCapabilitiesNode.aiVision,
    };
}
