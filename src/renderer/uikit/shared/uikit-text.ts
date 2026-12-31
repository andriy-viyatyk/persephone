/** Shared UI defaults for UIKit. Standalone consumers use these English values. */
export const defaultUikitText = {
    /** The language of the names of months and weekdays. */
    dateLocale: "en",
    close: "Close",
    loading: "Loading",
    collapse: "Collapse",
    expand: "Expand",
    resetZoom: "Reset Zoom",
    searchPlaceholder: "Search...",
    noRows: "no rows",
    progress: "Progress",
    removeTag: "Remove tag",
    moreActions: "More actions",
    all: "All",
    back: "Back",
    nothingFound: "Nothing found",
    emptyList: "No items",
    notLoaded: "Couldn't be loaded",
    more: "More",
    chooseDate: "Choose a date",
    previousMonth: "Previous month",
    nextMonth: "Next month",
    month: "Month",
    year: "Year",
    noDate: "This isn't a complete date",
} as const;

export type UikitText = { [K in keyof typeof defaultUikitText]: string };
export type UikitTextName = keyof UikitText;

let currentUikitText: UikitText = { ...defaultUikitText };

export function uikitText(name: UikitTextName): string {
    return currentUikitText[name];
}

export function setUikitText(overrides: Partial<UikitText>): void {
    currentUikitText = { ...defaultUikitText, ...overrides };
}
