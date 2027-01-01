import { t } from "../../shared/i18n/t";
import type { AdvancedTexts } from "@persephone-ui/advanced";
import type { GridTexts } from "@persephone-ui/av-grid";
import type { Texts } from "@persephone-ui/core";
import type { MarkdownTexts } from "@persephone-ui/markdown-viewer";
import type { UsedDateTexts } from "../controls/control-text";

// The texts of persephone-ui-kit in the language of the application. The types are those of the kit, so the compiler reports a text that is missing here.

export function translatedCoreTexts(): Texts {
    return {
        close: t("common.close"),
        clear: t("menus.clear"),
        cancel: t("common.cancel"),
        loading: t("common.loading"),
        noItems: t("uikit.emptyList"),
        nothingFound: t("uikit.nothingFound"),
        notLoaded: t("uikit.notLoaded"),
        tryAgain: t("menus.retry"),
        search: t("menus.searchPlaceholder"),
        more: t("uikit.more"),
        resize: t("uikit.resize"),
        from: t("uikit.rangeFrom"),
        to: t("uikit.rangeTo"),
        range: t("uikit.range"),
        selectAll: t("uikit.selectAll"),
        selectFound: t("uikit.selectFound"),
        countOfAll: t("uikit.countOfAll", { count: "{count}", all: "{all}" }),
        moreNotifications: t("uikit.waitingNotifications", { count: "{count}" }),
    };
}

export function translatedDateTexts(): UsedDateTexts {
    return {
        chooseDate: t("uikit.chooseDate"),
        previousMonth: t("uikit.previousMonth"),
        nextMonth: t("uikit.nextMonth"),
        month: t("uikit.month"),
        year: t("uikit.year"),
        noDate: t("uikit.noDate"),
        yearFarAway: t("uikit.yearFarAway", { from: "{from}", to: "{to}" }),
        chooseRange: t("uikit.chooseRange"),
        whichEnds: t("uikit.whichEnds"),
        fromDate: t("uikit.fromDate", { date: "{date}" }),
        toDate: t("uikit.toDate", { date: "{date}" }),
        noRange: t("uikit.noRange"),
        rangeOrder: t("uikit.rangeOrder"),
        monthsLeftOut: t("uikit.monthsLeftOut"),
    };
}

export function translatedAdvancedTexts(): AdvancedTexts {
    return {
        remove: t("uikit.removeTag"),
        all: t("uikit.all"),
        back: t("uikit.back"),
        newTab: t("browser.toolbarNewTab"),
        allTabs: t("uikit.allTabs"),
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
        find: t("menus.findPlaceholder"),
        previousMatch: t("menus.previousMatch", { shortcut: "Shift+Enter" }),
        nextMatch: t("menus.nextMatch", { shortcut: "Enter" }),
        foundOf: t("uikit.foundOf", { number: "{number}", all: "{all}" }),
    };
}

export function translatedMarkdownTexts(): MarkdownTexts {
    return {
        backToText: t("uikit.backToText"),
        copy: t("menus.copy"),
        copied: t("uikit.copied"),
        notCopied: t("uikit.notCopied"),
        failed: t("uikit.failed"),
    };
}

/** What a row is called is the option `rowNoun` of a grid: "row", "column" or "variable". */
export function translatedGridTexts(): GridTexts {
    return {
        copy: t("dialogs.popupCopy"),
        copyAs: t("uikit.gridCopyAs"),
        copyWithHeaders: t("uikit.gridCopyWithHeaders"),
        copyAsJson: "JSON",
        copyAsTable: t("uikit.gridCopyAsTable"),
        paste: t("dialogs.popupPaste"),
        row: "row", // a `rowNoun`, never shown
        insertRows: (count, noun) =>
            t(noun === "variable" ? "uikit.gridInsertVariables" : noun === "column" ? "uikit.gridInsertColumns" : "uikit.gridInsertRows", { count }),
        addRows: (count, noun) =>
            t(noun === "variable" ? "uikit.gridAddVariables" : noun === "column" ? "uikit.gridAddColumns" : "uikit.gridAddRows", { count }),
        deleteRows: (count, noun) =>
            t(noun === "variable" ? "uikit.gridDeleteVariables" : noun === "column" ? "uikit.gridDeleteColumns" : "uikit.gridDeleteRows", { count }),
        addRow: (noun) => t(noun === "variable" ? "uikit.gridAddVariable" : noun === "column" ? "uikit.gridAddColumn" : "uikit.gridAddRow"),
        insertColumns: (count) => t("uikit.gridInsertColumns", { count }),
        addColumns: (count) => t("uikit.gridAddColumns", { count }),
        deleteColumns: (count) => t("uikit.gridDeleteColumns", { count }),
        insertColumn: t("uikit.gridInsertColumn"),
        deleteColumn: t("uikit.gridDeleteColumn"),
        addColumn: t("uikit.gridAddColumn"),
        columns: t("uikit.gridColumns"),
        resetColumns: t("uikit.gridResetColumns"),
        fixedColumn: t("uikit.gridFixedColumn"),
        lastColumn: t("uikit.gridLastColumn"),
        onLastRow: t("uikit.gridOnLastRow"),
        selectRow: t("uikit.gridSelectRow"),
        filterOps: {
            in: t("uikit.filterIn"),
            notIn: t("uikit.filterNotIn"),
            contains: t("uikit.filterContains"),
            notContains: t("uikit.filterNotContains"),
            containsAny: t("uikit.filterContainsAny"),
            notContainsAny: t("uikit.filterNotContainsAny"),
            startsWith: t("uikit.filterStartsWith"),
            equals: t("uikit.filterEquals"),
            range: t("uikit.filterRange"),
            notRange: t("uikit.filterNotRange"),
            blank: t("uikit.filterBlank"),
            notBlank: t("uikit.filterNotBlank"),
        },
        filterNot: (values) => t("uikit.filterNot", { values }),
        filterQuoted: (text) => t("uikit.filterQuoted", { text }),
        filterFrom: (value) => t("uikit.filterFrom", { value }),
        filterTo: (value) => t("uikit.filterTo", { value }),
        filterPeriods: {
            "last-7-days": t("uikit.filterLast7Days"),
            "last-30-days": t("uikit.filterLast30Days"),
            "this-month": t("uikit.filterThisMonth"),
            "last-month": t("uikit.filterLastMonth"),
            "this-year": t("uikit.filterThisYear"),
            "next-30-days": t("uikit.filterNext30Days"),
        },
        filterOrEmpty: (condition) => t("uikit.filterOrEmpty", { condition }),
        filterNotEmpty: (condition) => t("uikit.filterButNotEmpty", { condition }),
        filterCondition: t("uikit.filterCondition"),
        filterWithEmpty: t("uikit.filterWithEmpty"),
        filterSearch: t("uikit.filterSearch"),
        filterText: t("uikit.filterText"),
        filterLines: t("uikit.filterLines"),
        filterAddValue: (text) => t("uikit.filterAddValue", { text }),
        filterMore: t("uikit.filterMore"),
        emptyValue: t("uikit.filterEmptyValue"),
        applyFilter: t("common.apply"),
        clearFilter: t("menus.clear"),
        clearAllFilters: t("uikit.filterClearAll"),
        removeFilter: (column) => t("uikit.filterRemove", { column }),
    };
}
