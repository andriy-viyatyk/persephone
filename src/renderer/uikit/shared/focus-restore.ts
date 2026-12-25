/**
 * The owner of open surfaces (dialogs, menus, popovers, the Menu Bar): where the keyboard goes when one closes,
 * and which one takes Escape.
 *
 * A surface calls `captureFocus()` when it opens and `release()` when it closes; this module keeps the one stack.
 * Being on the stack and having the keyboard are two facts: a popover joins when it opens and has the keyboard
 * only once the focus moved into it. One that never had it does not move the focus, except back past the press
 * on its own button. Other restorers (full-window editor overlays) call `restoreFocus()`.
 *
 * Re-focusing is correct for keyboard users, but it is *not* a user action, and anything
 * listening for `focusin` cannot tell the two apart: `:focus-visible` reports whatever the browser
 * inferred from the last real interaction, which after a mouse-driven close is not reliable.
 *
 * So the restorer says so explicitly. `focus()` dispatches `focusin` synchronously, so a listener
 * that consults `isRestoringFocus()` sees the flag for exactly the restore it belongs to. The
 * counter (rather than a boolean) keeps nesting honest if a restore ever runs inside another.
 *
 * A field that opens something when it gets the focus (tooltip, dropdown, suggestions) checks the flag.
 */
let restoreDepth = 0;

/** Run a programmatic focus change with `isRestoringFocus()` true. */
function asRestore(run: () => void): void {
    restoreDepth++;
    try {
        run();
    } finally {
        restoreDepth--;
    }
}

/** Re-focus `element` as a restore rather than as a user action. */
export function restoreFocus(element: HTMLElement): void {
    asRestore(() => element.focus());
}

/** True while a restore is dispatching its focus events. */
export function isRestoringFocus(): boolean {
    return restoreDepth > 0;
}

export interface FocusSurface {
    /** The element that holds the surface's focus. */
    readonly root: HTMLElement;
    /** Modal dialogs only: gives the dialog its first focus. Its presence marks a dialog. */
    readonly focusFirst?: () => void;
    /** The button that opened the surface. */
    readonly anchor?: () => Element | undefined;
    /** Whether the surface closes on Escape now. Absent: never. */
    readonly canClose?: () => boolean;
    /** Takes the keyboard as soon as it opens. Otherwise it has it once the focus moves into its root. */
    readonly takesFocus?: boolean;
}

export interface FocusHandle {
    /** A dialog, or a surface that has the keyboard, is above; this one must not take the focus. */
    readonly isCovered: boolean;
    /** This surface can close and no surface above it can: Escape is its key. */
    readonly isTopClosable: boolean;
    /** A surface above this one can close, so Escape is not this one's. */
    readonly isUnderClosable: boolean;
    /** Call on `focusin` on the root, with `relatedTarget`. */
    focusEntered(from: EventTarget | null): void;
    /**
     * Call once, after the surface has painted: when the saved element was removed by whatever opened the surface
     * (a popover that closed), return to where that closer put the focus.
     */
    settle(): void;
    /** Call when the surface closes, while its root is still in the document. Safe to call twice. */
    release(): void;
}

interface SurfaceEntry {
    readonly surface: FocusSurface;
    /** Where focus was when the surface opened; `null` for `<body>`. */
    readonly raw: HTMLElement | null;
    /** Where the focus goes back to. */
    saved: HTMLElement | null;
    /** A mouse press on the surface's button took the focus from `saved`. */
    readonly pressed: boolean;
    /** The open surface that `saved` lies in. */
    savedIn: SurfaceEntry | null;
    /** The focus is this surface's. */
    captured: boolean;
}

/** Open surfaces, oldest first. */
const openSurfaces: SurfaceEntry[] = [];

/** The last mouse press, until a key is pressed: where the focus was before the browser moved it. */
let press: { target: Element; before: HTMLElement; origin: HTMLElement } | undefined;
/** `event.code` of the key that is down. */
let downKey: string | undefined;
/** The key that closed a surface: its repeats are swallowed until it is released. */
let spentKey: string | undefined;

function focusedElement(): HTMLElement | null {
    const active = document.activeElement;
    return active instanceof HTMLElement && active !== document.body ? active : null;
}

function surfaceHolding(element: Node, except?: SurfaceEntry): SurfaceEntry | null {
    return [...openSurfaces].reverse().find((entry) => entry !== except && entry.surface.root.contains(element)) ?? null;
}

function isTextField(element: Element): boolean {
    return element.matches('input, textarea, [contenteditable]:not([contenteditable="false"])');
}

function recordPress(event: PointerEvent): void {
    press = undefined;
    const target = event.target;
    const before = focusedElement();
    if (event.button !== 0 || !(target instanceof Element) || !before) return;
    // A focus inside a surface that this press leaves is about to vanish: go on to what that surface saved.
    let origin = before;
    for (let step = 0; step < openSurfaces.length; step++) {
        const left = surfaceHolding(origin);
        if (!left?.saved || left.surface.root.contains(target)) break;
        origin = left.saved;
    }
    press = { target, before, origin };
}

/**
 * A press on the surface's button moved the focus from a text to that button (or to `<body>`): "where it was"
 * is the text. A button reached with the keyboard stays the place to return to.
 */
function pastPress(raw: HTMLElement | null, anchor: Element | undefined): HTMLElement | null {
    if (!press || !anchor?.contains(press.target) || !press.origin.isConnected) return raw;
    if (raw && (!anchor.contains(raw) || isTextField(raw))) return raw;
    return press.origin;
}

function onKeyDown(event: KeyboardEvent): void {
    if (event.repeat && event.code === spentKey) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
    }
    spentKey = undefined;
    downKey = event.code;
}

if (typeof document !== "undefined") {
    // Window capture runs before every other key listener, so a swallowed repeat reaches nobody.
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", (event) => {
        if (event.code === spentKey) spentKey = undefined;
        if (event.code === downKey) downKey = undefined;
    }, true);
    // The keyup goes elsewhere.
    window.addEventListener("blur", () => { downKey = spentKey = undefined; });
    document.addEventListener("pointerdown", recordPress, true);
    document.addEventListener("keydown", () => { press = undefined; }, true);
}

function hasKeyboard(entry: SurfaceEntry): boolean {
    // The second half covers a window without OS focus, where Chromium may send no `focusin`.
    return entry.captured || entry.surface.root.contains(document.activeElement);
}

function surfacesAbove(entry: SurfaceEntry): SurfaceEntry[] {
    const index = openSurfaces.indexOf(entry);
    return index < 0 ? [] : openSurfaces.slice(index + 1);
}

function canClose(entry: SurfaceEntry): boolean {
    return Boolean(entry.surface.canClose?.());
}

/** True while a surface that closes on Escape is open. */
export function hasClosableSurface(): boolean {
    return openSurfaces.some(canClose);
}

/** Put `surface` on the stack and record where its closing gives the focus back to. */
export function captureFocus(surface: FocusSurface): FocusHandle {
    const raw = focusedElement();
    const saved = pastPress(raw, surface.anchor?.());
    const entry: SurfaceEntry = {
        surface,
        raw,
        saved,
        pressed: saved !== raw,
        savedIn: saved ? surfaceHolding(saved) : null,
        captured: Boolean(surface.takesFocus || surface.focusFirst),
    };
    openSurfaces.push(entry);
    return {
        get isCovered() {
            return surfacesAbove(entry).some((other) => other.surface.focusFirst || hasKeyboard(other));
        },
        get isTopClosable() {
            return openSurfaces.includes(entry) && canClose(entry) && !surfacesAbove(entry).some(canClose);
        },
        get isUnderClosable() {
            return surfacesAbove(entry).some(canClose);
        },
        focusEntered: (from) => focusEntered(entry, from),
        settle: () => settleSurface(entry),
        release: () => releaseSurface(entry),
    };
}

function focusEntered(entry: SurfaceEntry, from: EventTarget | null): void {
    if (entry.captured) return;
    entry.captured = true;
    // The user moved after the surface opened: return to where they came from.
    if (from instanceof HTMLElement && from !== entry.raw && !entry.surface.root.contains(from)) {
        entry.saved = from;
        entry.savedIn = surfaceHolding(from, entry);
    }
}

function settleSurface(entry: SurfaceEntry): void {
    // `savedIn` targets are handed on at release; a connected target needs nothing.
    if (entry.savedIn || entry.saved?.isConnected) return;
    const active = focusedElement();
    if (!active || surfaceHolding(active)) return;
    entry.saved = active;
}

/** The focus is this surface's to give back: nobody else was given it. */
function isStillOurs(entry: SurfaceEntry): boolean {
    const { root, anchor } = entry.surface;
    const active = focusedElement();
    if (!active || root.contains(active)) return true;
    // A second press on the button that opened the surface moved the focus from it to that button.
    return Boolean(press && root.contains(press.before) && anchor?.()?.contains(press.target)
        && active.contains(press.target) && !isTextField(active));
}

/** The surface never had the focus, which still sits where the press on its button left it. */
function isOnPressedButton(entry: SurfaceEntry): boolean {
    const active = focusedElement();
    return entry.pressed && (active ? Boolean(entry.surface.anchor?.()?.contains(active)) : entry.raw === null);
}

function releaseSurface(entry: SurfaceEntry): void {
    const index = openSurfaces.indexOf(entry);
    if (index < 0) return;
    const hadKeyboard = hasKeyboard(entry);
    openSurfaces.splice(index, 1);

    // Whatever was saved inside this surface is about to vanish: hand our own target on.
    for (const other of openSurfaces) {
        if (other.savedIn !== entry) continue;
        other.saved = entry.saved;
        other.savedIn = entry.savedIn;
    }

    // The key that closed it must not go on to what gets the focus back, or close the next surface.
    if (hadKeyboard || downKey === "Escape" || downKey === "Enter" || downKey === "NumpadEnter") spentKey = downKey;

    // The user (or a menu item) moved focus elsewhere, or it never was this surface's: never touch it.
    if (!(hadKeyboard ? isStillOurs(entry) : isOnPressedButton(entry))) return;
    if (openSurfaces.slice(index).some(hasKeyboard)) return; // the surface above owns the keyboard

    const dialog = [...openSurfaces].reverse().find((other) => other.surface.focusFirst);
    const target = entry.saved;
    const allowed = target?.isConnected && (!dialog || openSurfaces
        .slice(openSurfaces.indexOf(dialog))
        .some((other) => other.surface.root.contains(target)));
    if (target && allowed) restoreFocus(target);
    else if (dialog) asRestore(() => dialog.surface.focusFirst?.());
}
