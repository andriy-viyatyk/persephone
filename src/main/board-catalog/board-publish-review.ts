import { DEFAULT_CATALOG_PUBLISH_EXCLUDES, isDefaultCatalogPublishExcluded } from "../../shared/catalog/catalog-publish";
import { CatalogPublishFileReview } from "../catalog/catalog-publish-review";

/** Board policy adapter for the neutral review and safe directory expansion. */
export class BoardPublishFileReview extends CatalogPublishFileReview {
    constructor() {
        super({ exclusions: DEFAULT_CATALOG_PUBLISH_EXCLUDES, isExcluded: isDefaultCatalogPublishExcluded, folderLabel: "board" });
    }
}

export const boardPublishFileReview = new BoardPublishFileReview();
