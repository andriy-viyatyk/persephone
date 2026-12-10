import type { ProviderWireErrorCode } from "../../../ipc/module-service-channels";

/** A provider operation failed or returned a result that violated its contract. */
export class ProviderOperationError extends Error {
    constructor(readonly code: ProviderWireErrorCode, message: string) {
        super(message);
        this.name = "ProviderOperationError";
    }
}
