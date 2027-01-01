// Find and replace of the code editor, made from the kit. The kit's own find bar searches the page, and CodeMirror has
// only the lines in view there.
import {
    SearchQuery, closeSearchPanel, findNext, findPrevious, getSearchQuery, replaceAll, replaceNext, runScopeHandlers, search, setSearchQuery,
} from "../../lib/codemirror.js";
import { advancedTexts } from "../../lib/ui-kit/advanced.js";
import { icon, texts } from "../../lib/ui-kit/core.js";
import { element, iconButton, textButton, textInput } from "../dom.js";
import { t } from "../i18n.js";

/** Counting goes through the whole document with each key, so it ends here. */
const MAX_COUNTED = 1000;

/** How many places the query has, and at which of them the selection is, from 1; 0 when at none. */
function countMatches(state, query) {
    const { from, to } = state.selection.main;
    let count = 0;
    let place = 0;
    for (const found of { [Symbol.iterator]: () => query.getCursor(state) }) {
        if (++count > MAX_COUNTED) break;
        if (found.from === from && found.to === to) place = count;
    }
    return { count, place };
}

function createFindPanel(view) {
    let query = getSearchQuery(view.state);
    const dom = element("div", "find-panel");
    dom.setAttribute("role", "search");

    const options = {};
    function change() {
        query = new SearchQuery({ search: find.value, replace: replace.value, ...options });
        view.dispatch({ effects: setSearchQuery.of(query) });
    }
    function toggle(name, content, label) {
        options[name] = query[name];
        const button = element("button", "pk-icon-button");
        button.type = "button";
        button.title = label;
        button.setAttribute("aria-label", label);
        button.setAttribute("aria-pressed", String(query[name]));
        button.append(content);
        button.addEventListener("click", () => {
            options[name] = !options[name];
            button.setAttribute("aria-pressed", String(options[name]));
            change();
        });
        return button;
    }

    const find = textInput({ label: advancedTexts.find, name: "find-text", onInput: change });
    find.value = query.search;
    find.setAttribute("main-field", "true"); // CodeMirror gives it the focus
    const counter = element("span", "find-count");
    counter.setAttribute("role", "status");
    const findRow = element("div", "find-row");
    findRow.append(
        find,
        toggle("caseSensitive", icon("case-sensitive"), t("find.case")),
        toggle("wholeWord", element("span", "", "ab"), t("find.word")),
        toggle("regexp", element("span", "", ".*"), t("find.regexp")),
        counter,
        iconButton("chevron-up", advancedTexts.previousMatch, () => findPrevious(view)),
        iconButton("chevron-down", advancedTexts.nextMatch, () => findNext(view)),
        iconButton("close", texts.close, () => closeSearchPanel(view)),
    );

    const replace = textInput({ label: t("find.replace"), name: "replace-text", onInput: change });
    replace.value = query.replace;
    const replaceRow = element("div", "find-row");
    replaceRow.append(
        replace,
        textButton(t("find.replace"), () => replaceNext(view), { size: "small", variant: "quiet" }),
        textButton(t("find.replaceAll"), () => replaceAll(view), { size: "small", variant: "quiet" }),
    );
    for (const input of [find, replace]) input.dataset.size = "small";
    dom.append(findRow);
    if (!view.state.readOnly) dom.append(replaceRow);
    for (const button of dom.querySelectorAll(".pk-icon-button")) button.dataset.size = "small";

    function show() {
        const { count, place } = query.valid ? countMatches(view.state, query) : { count: 0, place: 0 };
        if (!find.value) counter.textContent = "";
        else if (!count) counter.textContent = texts.nothingFound;
        else {
            const all = count > MAX_COUNTED ? `${MAX_COUNTED}+` : String(count);
            counter.textContent = place ? advancedTexts.foundOf.replace("{number}", place).replace("{all}", all) : all;
        }
        counter.toggleAttribute("data-nothing", Boolean(find.value) && !count);
    }

    dom.addEventListener("keydown", event => {
        const step = event.shiftKey ? findPrevious : findNext;
        if (event.key === "Escape") closeSearchPanel(view);
        else if (event.key === "F3" || (event.key === "Enter" && event.target === find)) step(view);
        else if (event.key === "Enter" && event.target === replace) replaceNext(view);
        else if (!runScopeHandlers(view, event, "search-panel")) return; // Ctrl+F and Ctrl+G
        event.preventDefault();
        event.stopPropagation();
    });

    return {
        dom,
        top: true,
        mount: () => { find.select(); show(); },
        update(update) {
            for (const transaction of update.transactions) {
                for (const effect of transaction.effects) {
                    if (!effect.is(setSearchQuery)) continue;
                    query = effect.value;
                    if (find.value !== query.search) find.value = query.search;
                }
            }
            if (update.docChanged || update.selectionSet || update.transactions.some(({ effects }) => effects.length)) show();
        },
    };
}

export const findPanel = search({ top: true, createPanel: createFindPanel });
