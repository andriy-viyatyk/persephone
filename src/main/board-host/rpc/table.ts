import type { BoardRpcHandlerTable, BoardRpcMethod } from "./types";
import { createAppHandlers } from "./app";
import { capabilityHandlers } from "./capabilities";
import { fileHandlers } from "./files";
import { serviceHandlers } from "./services";
import { storageHandlers } from "./storage";
import { createWatchHandlers } from "./watch";
import { createBrowserSessionHandlers } from "./browser-session";
import type { BoardBridgeConnections } from "../BoardBridgeConnections";
import type { BoardJobRetention } from "../BoardJobRetention";
import { hostRequest } from "./context";
import { createTerminalHandlers } from "./terminal";

type Disjoint<A, B> = Extract<keyof A, keyof B> extends never ? B : never;

function merge<A extends object, B extends object>(a: A, b: B & Disjoint<A, B>): A & B {
    return { ...a, ...b };
}

export function createBoardRpcHandlers(dependencies: {
    connections: BoardBridgeConnections;
    retention: BoardJobRetention;
    currentTimeout: () => number | undefined;
}): BoardRpcHandlerTable {
    const appHandlers = createAppHandlers({
        retention: dependencies.retention,
        currentTimeout: dependencies.currentTimeout,
        hostRequest,
    });
    const sessionHandlers = createBrowserSessionHandlers({
        connections: dependencies.connections,
        currentTimeout: dependencies.currentTimeout,
    });
    const handlers = merge(merge(merge(merge(merge(merge(
        fileHandlers,
        createWatchHandlers(dependencies.connections),
    ), serviceHandlers), capabilityHandlers), storageHandlers), appHandlers), sessionHandlers);
    const allHandlers = merge(handlers, createTerminalHandlers());
    return allHandlers satisfies BoardRpcHandlerTable;
}

export type { BoardRpcMethod };
