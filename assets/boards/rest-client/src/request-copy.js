import { copyRequestAs } from "./http-command-adapter.js";
import { t } from "./i18n.js";

const COPY_FORMATS = [
    ["request.copyAs.curlBash", "curl-bash"],
    ["request.copyAs.curlCmd", "curl-cmd"],
    ["request.copyAs.fetch", "fetch"],
    ["request.copyAs.fetchNode", "fetch-node"],
];

export function createCopyMenu(model, anchor, requestId) {
    const menu = document.createElement("div");
    menu.className = "request-copy-menu";
    menu.setAttribute("role", "menu");
    for (const [label, format] of COPY_FORMATS) {
        const item = document.createElement("button");
        item.type = "button";
        item.textContent = t(label);
        item.setAttribute("role", "menuitem");
        item.addEventListener("click", async () => {
            try {
                const request = model.requestById(requestId);
                if (request) await persephone.clipboard.writeText(copyRequestAs(request, format));
            } catch (error) {
                persephone.notify(error?.message || t("errors.copyRequest"), "error");
            }
            close();
        });
        menu.append(item);
    }
    const dismiss = event => { if (!menu.contains(event.target) && !anchor.contains(event.target)) close(); };
    const dismissKey = event => { if (event.key === "Escape") close(); };
    // Remove the listeners together with the menu, whoever removes it.
    const remove = menu.remove.bind(menu);
    function close() { document.removeEventListener("pointerdown", dismiss); document.removeEventListener("keydown", dismissKey); remove(); }
    menu.remove = close;
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", dismissKey);
    document.body.append(menu);
    const bounds = anchor.getBoundingClientRect();
    const menuBounds = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(4, Math.min(bounds.left, innerWidth - menuBounds.width - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(bounds.bottom, innerHeight - menuBounds.height - 4))}px`;
    return menu;
}
