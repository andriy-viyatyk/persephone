import { fillIcons, startClearButtons, startTooltips } from "./lib/ui-kit/core.js";

startTooltips(); // every title="…" in the look of the kit
startClearButtons(); // the x in inputs
fillIcons(); // draws <svg data-icon="…"></svg>; again after you add HTML

const t = (key, params) => persephone.i18n.t(key, params);
const out = document.getElementById("out");
const run = document.getElementById("run");

document.title = t("starter.title");
document.getElementById("title").textContent = t("starter.title");
document.getElementById("description").textContent = t("starter.description");
run.textContent = t("starter.run");
out.textContent = t("starter.output");

run.addEventListener("click", async () => {
    try {
        let result = { messageKey: "starter.result" };
        // To run the backend script scripts/hello.mjs: set "execute": true in board-manifest.json,
        // uncomment the next line, then reload the board and accept the new permission.
        // result = await persephone.executeNode("scripts/hello.mjs").getJson(/@@RESULT@@(.*)/);
        out.textContent = t(result.messageKey, result.params);
    } catch (error) {
        out.textContent = [error.message, error.stderr].filter(Boolean).join("\n");
    }
});
