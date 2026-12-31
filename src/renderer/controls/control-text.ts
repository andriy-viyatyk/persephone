import type { AdvancedTexts } from "@persephone-ui/advanced";
import type { GridTexts } from "@persephone-ui/av-grid";
import type { DateTexts } from "@persephone-ui/dates";
import type { MarkdownTexts } from "@persephone-ui/markdown-viewer";

/** The texts of the views in controls/ in English; `i18n/startup.ts` gives the translated ones. */
const defaultControlText = {
    loading: "Loading",
    searchPlaceholder: "Search...",
    progress: "Progress",
    removeTag: "Remove tag",
    moreActions: "More actions",
} as const;

export type ControlText = { [K in keyof typeof defaultControlText]: string };
export type ControlTextName = keyof ControlText;

let currentControlText: ControlText = defaultControlText;

export function controlText(name: ControlTextName): string {
    return currentControlText[name];
}

export function setControlText(texts: ControlText): void {
    currentControlText = texts;
}

/** Without those of the time field, which Persephone doesn't use, and those for limits of dates and ranges, which none of its fields has. */
export type UsedDateTexts = Omit<
    DateTexts,
    | "chooseTime" | "hour" | "minute" | "halfOfDay" | "noTime" | "timeTooEarly" | "timeTooLate"
    | "dateTooEarly" | "dateTooLate" | "dateDisabled" | "rangeTooShort" | "rangeTooLong" | "rangeDisabled"
>;

/** The texts of the packages of persephone-ui-kit that are loaded later: the application gives them when it starts, and `kit-*.ts` hands them on. */
export interface LaterKitTexts {
    /** The language of the names of months and weekdays. */
    dateLocale: string;
    dates: UsedDateTexts;
    advanced: AdvancedTexts;
    markdown: MarkdownTexts;
    grid: GridTexts;
}

let currentKitTexts: Partial<LaterKitTexts> = {};

export function laterKitTexts(): Partial<LaterKitTexts> {
    return currentKitTexts;
}

export function setLaterKitTexts(texts: LaterKitTexts): void {
    currentKitTexts = texts;
}
