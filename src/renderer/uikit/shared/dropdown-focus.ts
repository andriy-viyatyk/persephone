/** True when focus landed outside both a dropdown's field and its floating list. */
export function focusLeftDropdown(event: FocusEvent, field: Element, list: Element | null): boolean {
    const target = event.target;
    return target instanceof Node && !field.contains(target) && !list?.contains(target);
}
