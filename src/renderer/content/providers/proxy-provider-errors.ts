import type { ProviderOperation } from "../../../ipc/module-service-channels";
import { ProviderOperationError } from "./provider-operation-error";
import { ProviderUnavailableError, providerDeclarationFor } from "../registry";

export function invalidProviderResult(operation: ProviderOperation | string): ProviderOperationError {
    return new ProviderOperationError(
        "provider-invalid-result",
        `Provider operation "${operation}" returned a malformed result.`,
    );
}

export function providerUnavailableError(type: string, error: unknown): ProviderUnavailableError {
    const unavailable = new ProviderUnavailableError(type, providerDeclarationFor(type));
    unavailable.cause = error;
    return unavailable;
}
