import { isTestInstance } from "./instance-options";
import { parseTestLoopbackUrl } from "./loopback-url";

export const TEST_PUBLISHED_BOARDS_CATALOG_URL_ENV = "PERSEPHONE_TEST_BOARDS_CATALOG_URL";

export type PublishedBoardsCatalogBase =
    | { mode: "app" }
    | { mode: "test"; url?: string };

/** Select the catalog trust boundary and validate the test-only loopback override. */
export function getPublishedBoardsCatalogBase(): PublishedBoardsCatalogBase {
    if (!isTestInstance()) return { mode: "app" };

    return { mode: "test", url: parseTestLoopbackUrl(process.env[TEST_PUBLISHED_BOARDS_CATALOG_URL_ENV]) };
}
