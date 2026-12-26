import type { terminalService } from "./terminal-service";
import type { CapabilityBackend, CapabilityBackendCall, CapabilityBackendChannelOpen } from "../capability/capability-backend";

/** Routes the provider-neutral terminal capability to its main-owned lifecycle service. */
export class TerminalBackend implements CapabilityBackend {
    constructor(private readonly service: Pick<typeof terminalService, "call" | "openChannel">) {}

    call(request: CapabilityBackendCall): Promise<unknown> {
        return this.service.call(request);
    }

    openChannel(request: CapabilityBackendChannelOpen) {
        return this.service.openChannel(request);
    }
}
