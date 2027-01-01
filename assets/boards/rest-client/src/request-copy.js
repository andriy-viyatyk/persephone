import { Menu } from "../lib/ui-kit/core.js";
import { copyRequestAs } from "./http-command-adapter.js";
import { t } from "./i18n.js";

const COPY_FORMATS = [
    ["request.copyAs.curlBash", "curl-bash"],
    ["request.copyAs.curlCmd", "curl-cmd"],
    ["request.copyAs.fetch", "fetch"],
    ["request.copyAs.fetchNode", "fetch-node"],
];

/** The menu behind `button`. `requestOf` gives the request at the moment of the choice. */
export function createCopyMenu(button, requestOf) {
    const copy = async format => {
        try {
            const request = requestOf();
            if (request) await persephone.clipboard.writeText(copyRequestAs(request, format));
        } catch (error) {
            persephone.notify(error?.message || t("errors.copyRequest"), "error");
        }
    };
    return new Menu({
        button,
        placement: "bottom-end",
        items: COPY_FORMATS.map(([label, format]) => ({ label: t(label), name: `copy-as-${format}`, onClick: () => copy(format) })),
    });
}
