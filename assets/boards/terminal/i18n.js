// Texts of the page in the language of the user, and those that the kit brings itself.
import { texts } from "./lib/ui-kit/core.js";
import { P, t } from "./board-context.js";

const ATTRIBUTES = { i18nPlaceholder: "placeholder", i18nAriaLabel: "aria-label" };

/** Call it once, before the first component of the kit is made. */
export function translatePage() {
  document.documentElement.lang = P.locale?.code || "en";
  document.title = t("app.title");
  for (const node of document.querySelectorAll("[data-i18n]")) node.textContent = t(node.dataset.i18n);
  for (const [name, attribute] of Object.entries(ATTRIBUTES)) {
    const selector = `[data-${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}]`;
    for (const node of document.querySelectorAll(selector)) node.setAttribute(attribute, t(node.dataset[name]));
  }
  // Only the tab list shows them: the x of a tab, and the arrow beside "New terminal".
  texts.close = t("action.close");
  texts.more = t("action.otherShells");
}
