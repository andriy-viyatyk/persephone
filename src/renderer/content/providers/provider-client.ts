import { moduleService } from "../../api/module-service/module-service";
import type { ProviderOperation, ProviderRequest } from "../../../ipc/module-service-channels";
import { parseProviderResult, type ProviderSuccess } from "../../../ipc/provider-wire";
import { ProviderOperationError } from "./provider-operation-error";
import { invalidProviderResult, providerUnavailableError } from "./proxy-provider-errors";

/** A provider-operation error passes through; any transport/lease failure becomes ProviderUnavailableError. */
function mapProviderRequestError(type: string, error: unknown): Error {
    return error instanceof ProviderOperationError ? error : providerUnavailableError(type, error);
}

/** The one renderer client for the provider wire: transport, result check, error mapping. */
export async function providerRequest<Op extends ProviderOperation>(
    boardRoot: string,
    message: ProviderRequest & { operation: Op },
    signal?: AbortSignal,
): Promise<ProviderSuccess<Op>> {
    try {
        const value: unknown = await moduleService.request(boardRoot, message, signal);
        const result = parseProviderResult(message, value);
        if (!result) throw invalidProviderResult(message.operation);
        if (result.ok === false) throw new ProviderOperationError(result.error.code, result.error.message);
        return result as ProviderSuccess<Op>;
    } catch (error: unknown) {
        throw mapProviderRequestError(message.type, error);
    }
}
