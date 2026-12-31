/** Sets a `data-` attribute, or takes it away: `data-disabled="undefined"` would still match `[data-disabled]`. */
export function setData(dataset: DOMStringMap, key: string, value: string | undefined): void {
    if (value === undefined) delete dataset[key];
    else dataset[key] = value;
}
