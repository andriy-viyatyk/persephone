export const BROWSER_SESSION_ARG = "--persephone-browser-session=";

/** The one parser of the session-window argument (main builds it, the renderer reads it). */
export function readBrowserSessionId(argv: readonly string[]): string | undefined {
    const arg = argv.find((item) => item.startsWith(BROWSER_SESSION_ARG));
    const id = arg ? arg.slice(BROWSER_SESSION_ARG.length) : "";
    return id || undefined;
}
