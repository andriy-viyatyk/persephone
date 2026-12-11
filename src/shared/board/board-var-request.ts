import type { ServiceBoardVarOperation } from "../../ipc/module-service-channels";

/** A validated board environment-variable request from a module service. The last argument slot is the
 *  optional environment name. */
export type BoardVarRequest =
    | { operation: "get" | "delete"; args: [name: string, env: string | undefined] }
    | { operation: "set"; args: [name: string, value: string, env: string | undefined] }
    | { operation: "keys"; args: [env: string | undefined] };

const isOptionalString = (value: unknown): value is string | undefined => value === undefined || typeof value === "string";

/** Returns the request when `operation` and `args` have exactly the shape the service API sends, otherwise
 *  undefined. Callers choose their own error (adapter: `service-error`, renderer RPC: `invalid-params`). */
export function parseBoardVarRequest(operation: unknown, args: unknown): BoardVarRequest | undefined {
    if (!Array.isArray(args)) return undefined;
    // Narrowing an untrusted value; the default branch handles anything else.
    const operationName = operation as ServiceBoardVarOperation;
    switch (operationName) {
        case "get":
        case "delete":
            return args.length === 2 && typeof args[0] === "string" && isOptionalString(args[1])
                ? { operation: operationName, args: [args[0], args[1]] } : undefined;
        case "set":
            return args.length === 3 && typeof args[0] === "string" && typeof args[1] === "string" && isOptionalString(args[2])
                ? { operation: "set", args: [args[0], args[1], args[2]] } : undefined;
        case "keys":
            return args.length === 1 && isOptionalString(args[0]) ? { operation: "keys", args: [args[0]] } : undefined;
        default:
            return undefined;
    }
}
