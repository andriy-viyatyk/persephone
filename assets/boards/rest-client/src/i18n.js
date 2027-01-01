import { advancedTexts } from "../lib/ui-kit/advanced.js";
import { texts } from "../lib/ui-kit/core.js";

export function t(key, params) {
    return persephone.i18n.t(key, params);
}

/** The kit fills these in itself, so they stay as they are. */
const PLACEHOLDERS = { number: "{number}", all: "{all}" };

/**
 * Replaces the texts that the kit brings with those in lang/, which have the same names after "kit.". Only those are
 * there that this board can show. Call it once, before the first component of the kit is made.
 */
export function translateKit() {
    document.documentElement.lang = persephone.locale.code;
    for (const kitTexts of [texts, advancedTexts]) {
        for (const name of Object.keys(kitTexts)) {
            if (persephone.i18n.has(`kit.${name}`)) kitTexts[name] = t(`kit.${name}`, PLACEHOLDERS);
        }
    }
}
