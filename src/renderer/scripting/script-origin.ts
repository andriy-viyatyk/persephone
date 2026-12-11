/** Who started a script run. Set once by ScriptContext. */
export type ScriptOrigin = "user" | "agent" | "autoload" | "board";

/**
 * The one predicate for "an agent is calling": MCP script.execute and the `call` tree ("agent") and a board's
 * persephone.call ("board"). The user's own scripts (F5, autoload) are not agent callers.
 */
export function isAgentCaller(origin: ScriptOrigin | undefined): boolean {
    return origin === "agent" || origin === "board";
}

/** Browser pages a context opens are the agent's own only for "agent"; a board's pages are not agent-opened. */
export function originOpensAgentPages(origin: ScriptOrigin | undefined): boolean {
    return origin === "agent";
}

/** The origin a page script run by this caller gets: an agent caller keeps its origin, everyone else runs as the user. */
export function scriptRunOrigin(origin: ScriptOrigin | undefined): ScriptOrigin {
    return origin !== undefined && isAgentCaller(origin) ? origin : "user";
}
