import { isTestInstance } from "./instance-options";
import { parseTestLoopbackUrl } from "./loopback-url";

export const TEST_UPDATE_URL_ENV = "PERSEPHONE_TEST_UPDATE_URL";

export type UpdateCheckSource =
    | { mode: "app" }
    | { mode: "test"; url?: string };

/** A test instance never reaches the published releases; it asks only the loopback override. */
export function getUpdateCheckSource(): UpdateCheckSource {
    if (!isTestInstance()) return { mode: "app" };
    return { mode: "test", url: parseTestLoopbackUrl(process.env[TEST_UPDATE_URL_ENV]) };
}
