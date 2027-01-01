// Focus-ownership helpers for the editor autofocus flows.
//
// Persephone editors autofocus themselves so that activating a page (opening a
// new tab, switching tabs) lets the user type immediately without an extra
// click. But *navigating* a page — loading a new editor into the already-active
// page from a sidebar panel (Explorer tree click, Git panel, Archive/Mneme
// trees) — must NOT steal focus: the user is still working in the sidebar
// (e.g. walking the Explorer tree with the keyboard).
//
// The two cases are distinguished by where keyboard focus lives at the moment
// the editor would grab it: during sidebar-driven navigation, focus is inside
// the secondary-views container; during activation it is on the page chrome or
// the body (clicking a tab blurs the sidebar), and keyboard-driven page
// switches (which keep sidebar focus) go through `showPage`, which focuses the
// editor, unless a dialog, a popover or the Menu Bar holds the keyboard.

/**
 * True when keyboard focus currently lives inside a sidebar (secondary-views)
 * panel. Editors consult this to skip their mount/navigation autofocus; page
 * activation paths (tab switch / new page) do not consult it.
 */
export function isFocusInSidebar(): boolean {
    return !!document.activeElement?.closest(
        '[data-name="secondary-views-container"]',
    );
}

/**
 * True while the keyboard is in a popover or in the Menu Bar, which keep it (`data-keeps-keyboard` on the root): a page
 * that finishes loading must not take the next keys. They close before they open a page, so that page can take the
 * focus; a page chosen in the open Menu Bar gets it when the bar closes.
 */
export function isFocusInKeyboardPopover(): boolean {
    return !!document.activeElement?.closest("[data-keeps-keyboard]");
}

/**
 * Call it before the focus leaves an element by code: while the window itself has no focus the browser sends no `blur` then.
 * An editor that is not told goes on as the focused one: Monaco runs Ctrl+A and Ctrl+Z of the next editor in it.
 */
export function releaseFocusInInactiveWindow(): void {
    const active = document.activeElement;
    if (document.hasFocus() || !(active instanceof HTMLElement) || active === document.body) return;
    active.blur();
    active.dispatchEvent(new FocusEvent("blur"));
    active.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
}
