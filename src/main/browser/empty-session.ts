import { webContents, type Session } from "electron";
import { errMessage } from "../../shared/utils";

/** Release everything a session holds. The proxy is not touched. Every step runs; the failures are returned. */
export async function emptySession(ses: Session): Promise<string[]> {
    const failures: string[] = [];
    const step = async (name: string, run: () => Promise<unknown>): Promise<void> => {
        try {
            await run();
        } catch (error) {
            failures.push(`${name}: ${errMessage(error)}`);
        }
    };
    await step("close connections", () => ses.closeAllConnections());
    await Promise.all([
        step("clear storage", () => ses.clearStorageData()), // cookies, service workers, cache storage
        step("clear the cache", () => ses.clearCache()),
        step("clear the code caches", () => ses.clearCodeCaches({})),
        step("clear the shared dictionaries", () => ses.clearSharedDictionaryCache()),
        step("clear the host resolver cache", () => ses.clearHostResolverCache()),
        step("clear the auth cache", () => ses.clearAuthCache()),
    ]);
    return failures;
}

/** Wait until no page of any window uses the session; gives up after `timeoutMs`. */
export async function waitForNoContents(ses: Session, timeoutMs: number): Promise<void> {
    const end = Date.now() + timeoutMs;
    while (webContents.getAllWebContents().some((c) => !c.isDestroyed() && c.session === ses) && Date.now() < end) {
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
}
