import { startupEnvironment } from "../core/startup-environment";
import { parseJSON5 } from "../core/utils/parse-utils";
import { fpJoin } from "../core/utils/file-path";
import { errMessage } from "../../shared/utils";
import { loadLanguagePacks } from "../../shared/i18n/load-packs";
import { resolveLocale } from "../../shared/i18n/resolve-locale";
import { createPseudoLocalePack } from "../../shared/i18n/pseudo-locale";
import { getActiveLocale, setActiveLocale } from "../../shared/i18n/active-locale";
import { setLocalePacks, t, getPluralCategories } from "../../shared/i18n/t";
import { hashEnglishMessage } from "../../shared/i18n/hash";
import { formatDate, formatDateTime, formatTime, formatRelativeTime, formatNumber, formatUnit, formatBytes } from "../core/utils/format";
import { api } from "../../ipc/renderer/api";
import type { LanguagePack } from "../../shared/i18n/pack";
import { texts } from "@persephone-ui/core";
import { setGridTexts, setUikitText } from "../uikit/shared/uikit-text";
import { translatedGridTexts } from "./grid-texts";

const nodeFs = require("fs") as typeof import("fs");

function readDirectory(directory: string): LanguagePack[] {
    try {
        if (!nodeFs.existsSync(directory)) return [];
        const files = nodeFs.readdirSync(directory, { withFileTypes: true });
        const packFiles = files.flatMap((entry) => {
            if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".lang.json")) return [];
            try {
                const filePath = fpJoin(directory, entry.name);
                const text = nodeFs.readFileSync(filePath, "utf8");
                let parseError: unknown;
                const value = parseJSON5(text, (error) => { parseError = error; });
                if (parseError || value === undefined) {
                    console.warn(`[i18n] Skipping ${entry.name}: ${errMessage(parseError, "invalid JSON5")}`);
                    return [];
                }
                return [{ filename: entry.name, value }];
            } catch (error) {
                console.warn(`[i18n] Skipping ${entry.name}: ${errMessage(error)}`);
                return [];
            }
        });
        const result = loadLanguagePacks(packFiles);
        result.warnings.forEach((warning) => console.warn(`[i18n] ${warning}`));
        return result.packs;
    } catch (error) {
        console.warn(`[i18n] Could not read ${directory}: ${errMessage(error)}`);
        return [];
    }
}

const PREFERRED_LANGUAGES_ARG = "--persephone-preferred-languages=";
const LANGUAGES_DIR_ARG = "--persephone-languages-dir=";

function readStartupArguments(): { preferred: string[]; assetDirectory: string } {
    let preferred: string[] = [];
    let assetDirectory = "";
    for (const argument of process.argv) {
        if (argument.startsWith(PREFERRED_LANGUAGES_ARG)) {
            try {
                const parsed: unknown = JSON.parse(argument.slice(PREFERRED_LANGUAGES_ARG.length));
                if (Array.isArray(parsed) && parsed.every((value) => typeof value === "string")) preferred = parsed;
            } catch { /* A malformed list leaves the OS preference empty, which resolves to English. */ }
        } else if (argument.startsWith(LANGUAGES_DIR_ARG)) {
            assetDirectory = argument.slice(LANGUAGES_DIR_ARG.length);
        }
    }
    return { preferred, assetDirectory };
}

const startupArguments = readStartupArguments();
const builtInPacks = readDirectory(startupArguments.assetDirectory);
const userPacks = readDirectory(fpJoin(startupEnvironment.dataDirectory, "languages"));
const allPacks = [...builtInPacks, ...userPacks];
const requestedLocale = typeof startupEnvironment.settings.language === "string"
    ? startupEnvironment.settings.language
    : "auto";
const activeLocale = resolveLocale(requestedLocale, startupArguments.preferred, allPacks);
const builtInPack = builtInPacks.find((pack) => pack.code.toLowerCase() === activeLocale.toLowerCase());
const userPack = userPacks.find((pack) => pack.code.toLowerCase() === activeLocale.toLowerCase());
const pseudoPack = activeLocale === "en-XA" ? createPseudoLocalePack() : undefined;

setActiveLocale(activeLocale);
setLocalePacks(userPack ?? pseudoPack, builtInPack);
setUikitText({
    dateLocale: activeLocale === "en-XA" ? "en" : activeLocale,
    close: t("common.close"),
    loading: t("common.loading"),
    searchPlaceholder: t("menus.searchPlaceholder"),
    collapse: t("uikit.collapse"),
    expand: t("uikit.expand"),
    noRows: t("uikit.noRows"),
    progress: t("uikit.progress"),
    removeTag: t("uikit.removeTag"),
    moreActions: t("uikit.moreActions"),
    all: t("uikit.all"),
    back: t("uikit.back"),
    nothingFound: t("uikit.nothingFound"),
    emptyList: t("uikit.emptyList"),
    notLoaded: t("uikit.notLoaded"),
    more: t("uikit.more"),
    chooseDate: t("uikit.chooseDate"),
    previousMonth: t("uikit.previousMonth"),
    nextMonth: t("uikit.nextMonth"),
    month: t("uikit.month"),
    year: t("uikit.year"),
    noDate: t("uikit.noDate"),
    chooseRange: t("uikit.chooseRange"),
    whichEnds: t("uikit.whichEnds"),
    fromDate: t("uikit.fromDate", { date: "{date}" }),
    toDate: t("uikit.toDate", { date: "{date}" }),
    noRange: t("uikit.noRange"),
    rangeOrder: t("uikit.rangeOrder"),
    monthsLeftOut: t("uikit.monthsLeftOut"),
    whichNumbers: t("uikit.whichNumbers"),
    calculator: t("uikit.calculator"),
    deleteLast: t("uikit.deleteLast"),
    workOut: t("uikit.workOut"),
    noNumber: t("uikit.noNumber"),
    numberOrder: t("uikit.numberOrder"),
    zoomIn: t("uikit.zoomIn"),
    zoomOut: t("uikit.zoomOut"),
    fit: t("uikit.fit"),
    actualSize: t("uikit.actualSize"),
    noPicture: t("uikit.noPicture"),
    foundOf: t("uikit.foundOf", { number: "{number}", all: "{all}" }),
    copied: t("uikit.copied"),
    notCopied: t("uikit.notCopied"),
    failed: t("uikit.failed"),
    backToText: t("uikit.backToText"),
    copy: t("menus.copy"),
    find: t("menus.findPlaceholder"),
    previousMatch: t("menus.previousMatch", { shortcut: "Shift+Enter" }),
    nextMatch: t("menus.nextMatch", { shortcut: "Enter" }),
});
setGridTexts(translatedGridTexts());
texts.loading = t("common.loading");
texts.search = t("menus.searchPlaceholder");
texts.nothingFound = t("uikit.nothingFound");
texts.noItems = t("uikit.emptyList");
texts.notLoaded = t("uikit.notLoaded");
texts.tryAgain = t("menus.retry");
texts.more = t("uikit.more");
texts.selectAll = t("uikit.selectAll");
texts.clear = t("menus.clear");
texts.close = t("common.close");
texts.from = t("uikit.rangeFrom");
texts.to = t("uikit.rangeTo");
texts.range = t("uikit.range");
texts.cancel = t("common.cancel");
texts.moreNotifications = t("uikit.waitingNotifications", { count: "{count}" });

export interface RefreshedLanguagePacks {
    readonly builtInPacks: LanguagePack[];
    readonly userPacks: LanguagePack[];
    readonly preferredLanguages: string[];
}

/** Re-scan the same pack directories used during startup, applying the shared validator. */
export async function refreshLanguagePacks(): Promise<RefreshedLanguagePacks> {
    const [assetDirectory, userDataDirectory] = await Promise.all([
        api.getAssetsPath("languages"),
        api.getCommonFolder("userData"),
    ]);
    return {
        builtInPacks: readDirectory(assetDirectory),
        userPacks: readDirectory(fpJoin(userDataDirectory, "data", "languages")),
        preferredLanguages: [...startupArguments.preferred],
    };
}

export function getStartupPreferredLanguages(): readonly string[] {
    return startupArguments.preferred;
}

if (import.meta.env.DEV) {
    Object.defineProperty(globalThis, "__persephoneI18nDebug", {
        configurable: false,
        enumerable: false,
        writable: false,
        value: Object.freeze({
            t,
            getActiveLocale,
            pluralCategories: getPluralCategories,
            hashEnglishMessage,
            formatDate,
            formatDateTime,
            formatTime,
            formatRelativeTime,
            formatNumber,
            formatUnit,
            formatBytes,
        }),
    });
}

void api.setActiveLocale(activeLocale).catch((error: unknown) => {
    console.warn(`[i18n] Could not report locale to main: ${errMessage(error)}`);
});
