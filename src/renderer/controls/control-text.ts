import type { gridTexts } from "@persephone-ui/av-grid";

/** The texts of controls/ and of the kit in English; `i18n/startup.ts` gives the translated ones. */
export const defaultControlText = {
    /** The language of the names of months and weekdays. */
    dateLocale: "en",
    loading: "Loading",
    searchPlaceholder: "Search...",
    progress: "Progress",
    removeTag: "Remove tag",
    moreActions: "More actions",
    all: "All",
    back: "Back",
    chooseDate: "Choose a date",
    previousMonth: "Previous month",
    nextMonth: "Next month",
    month: "Month",
    year: "Year",
    noDate: "This isn't a complete date",
    yearFarAway: "Only the years from {from} to {to}",
    chooseRange: "Choose the first and the last day",
    whichEnds: "First day, last day or both",
    fromDate: "From {date}",
    toDate: "To {date}",
    noRange: "These aren't two complete dates",
    rangeOrder: "The end is before the beginning",
    monthsLeftOut: "Months are left out here",
    whichNumbers: "Lowest number, highest number or both",
    calculator: "Calculator",
    deleteLast: "Delete the last character",
    workOut: "Work it out",
    noNumber: "This isn't a number",
    numberOrder: "The first number is greater than the second one",
    zoomIn: "Zoom in",
    zoomOut: "Zoom out",
    fit: "Fit",
    actualSize: "Actual size",
    noPicture: "The picture can't be shown",
    foundOf: "{number} of {all}",
    copied: "Copied",
    notCopied: "Couldn't be copied",
    failed: "That didn't work",
    backToText: "Back to the text",
    copy: "Copy",
    find: "Find...",
    previousMatch: "Previous Match (Shift+Enter)",
    nextMatch: "Next Match (Enter)",
} as const;

export type ControlText = { [K in keyof typeof defaultControlText]: string };
export type ControlTextName = keyof ControlText;

let currentControlText: ControlText = { ...defaultControlText };

export function controlText(name: ControlTextName): string {
    return currentControlText[name];
}

export function setControlText(overrides: Partial<ControlText>): void {
    currentControlText = { ...defaultControlText, ...overrides };
}

/** The texts of the data grid, for `kit-grid.ts`: the application gives them when it starts, and the grid is loaded later. */
export type GridTexts = typeof gridTexts;

let currentGridTexts: Partial<GridTexts> = {};

export function appGridTexts(): Partial<GridTexts> {
    return currentGridTexts;
}

export function setGridTexts(texts: Partial<GridTexts>): void {
    currentGridTexts = texts;
}
