import { Select } from "../../lib/ui-kit/core.js";
import { t } from "../i18n.js";

const NAMES = { json: "JSON", javascript: "JavaScript", html: "HTML", xml: "XML", css: "CSS", yaml: "YAML" };

export function createLanguageSelect({ languages, name, label, onChange }) {
    const select = new Select({
        items: languages.map(value => ({ value, label: NAMES[value] ?? t("language.plaintext"), name: `${name}-${value}` })),
        value: "plaintext", label, size: "small", onChange,
    });
    select.mount().dataset.name = name;
    select.root.classList.add("language-select");
    return select;
}
