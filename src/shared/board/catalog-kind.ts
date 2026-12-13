import type { CatalogKindDescription } from "../catalog/catalog-kind";
import { validateCatalogBoardPath } from "./catalog-format";
import { isSafeBoardId } from "./board-data-id";
import { formatCatalogReleaseTag } from "./catalog-release";
import { parseReleaseManifest } from "./board-checkout";

const notImplemented = { kind: "not-implemented" } as const;

export const boardCatalogKind: CatalogKindDescription = {
    kind: "board",
    catalogFile: "catalog.json",
    entriesKey: "boards",
    isValidId: isSafeBoardId,
    defaultPath: (id) => {
        if (!isSafeBoardId(id) || id.length > 255) throw new TypeError("Invalid board catalog id.");
        return validateCatalogBoardPath(id, `boards/${id}`);
    },
    formatTag: formatCatalogReleaseTag,
    manifestFile: "board-manifest.json",
    readReleaseVersion: (text, _id, tagVersion) => {
        const parsed = parseReleaseManifest(text, tagVersion);
        return "error" in parsed ? parsed : { version: parsed.version };
    },
    installParent: notImplemented,
    registration: notImplemented,
};
