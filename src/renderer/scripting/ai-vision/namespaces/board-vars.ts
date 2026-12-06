import type { IBoardVars } from "../../../api/types/board-vars";
import type { IAiMember, IAiVisionDescriptor } from "ai-vision";

const BOARD_VARS_MEMBERS: readonly IAiMember[] = [
    { name: "namespaceFor", kind: "method", signature: "namespaceFor(boardRoot)", summary: "The namespace key of a board's environment store." },
    { name: "get", kind: "method", signature: "get(namespace, name, env?)", summary: "Read one stored variable." },
    { name: "set", kind: "method", signature: "set(namespace, name, value, env?)", summary: "Store one board environment value (may be a secret).", caution: "overwrites a stored value" },
    { name: "list", kind: "method", signature: "list(namespace, env?)", summary: "Variable names in a profile." },
    { name: "listNamespaces", kind: "method", signature: "listNamespaces()", summary: "Configured environment namespaces." },
    { name: "show", kind: "method", signature: "show(namespace?)", summary: "Open the built-in environment-variable editor." },
];

export function describeBoardVars(_instance: unknown): IAiVisionDescriptor {
    return {
        kind: "BoardVars",
        summary: "Board environment variables and secrets. Any call can block on first-time storage setup or an unlock prompt for the user.",
        members: BOARD_VARS_MEMBERS,
        summarize: () => ({ kind: "BoardVars" }),
    };
}

export type { IBoardVars };
