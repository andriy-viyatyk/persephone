/**
 * The owner of overlay focus: give focus back to the control a transient surface took it from.
 *
 * Dialogs and menus call `captureFocus()` when they open and `release()` when they close; this
 * module keeps the stack of open surfaces and decides where the keyboard goes. Other restorers
 * (full-window editor overlays, popovers) call `restoreFocus()`.
 *
 * Re-focusing is correct for keyboard users, but it is *not* a user action, and anything
 * listening for `focusin` cannot tell the two apart: `:focus-visible` reports whatever the browser
 * inferred from the last real interaction, which after a mouse-driven close is not reliable.
 *
 * So the restorer says so explicitly. `focus()` dispatches `focusin` synchronously, so a listener
 * that consults `isRestoringFocus()` sees the flag for exactly the restore it belongs to. The
 * counter (rather than a boolean) keeps nesting honest if a restore ever runs inside another.
 *
 * The tooltip attachment is the first consumer: without this, closing an "Unsaved Changes" dialog
 * re-focused the tab's close button and popped its tooltip open under a pointer that had been
 * somewhere else for several seconds.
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
}

export interface FocusHandle {
    /** True while a surface opened after this one is open; a covered surface must not take the focus. */
    readonly isCovered: boolean;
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
    saved: HTMLElement | null;
    /** The open surface that `saved` lies in. */
    savedIn: SurfaceEntry | null;
}

/** Open surfaces, oldest first. */
const openSurfaces: SurfaceEntry[] = [];

/** Record where focus is before `surface` takes it. */
export function captureFocus(surface: FocusSurface): FocusHandle {
    const active = document.activeElement;
    const saved = active instanceof HTMLElement && active !== document.body ? active : null;
    const savedIn = saved
        ? [...openSurfaces].reverse().find((entry) => entry.surface.root.contains(saved)) ?? null
        : null;
    const entry: SurfaceEntry = { surface, saved, savedIn };
    openSurfaces.push(entry);
    return {
        get isCovered() {
            const index = openSurfaces.indexOf(entry);
            return index >= 0 && index < openSurfaces.length - 1;
        },
        settle: () => settleSurface(entry),
        release: () => releaseSurface(entry),
    };
}

function settleSurface(entry: SurfaceEntry): void {
    // `savedIn` targets are handed on at release; a connected target needs nothing.
    if (entry.savedIn || entry.saved?.isConnected) return;
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || active === document.body) return;
    if (openSurfaces.some((other) => other.surface.root.contains(active))) return;
    entry.saved = active;
}

function releaseSurface(entry: SurfaceEntry): void {
    const index = openSurfaces.indexOf(entry);
    if (index < 0) return;
    const covered = index < openSurfaces.length - 1;
    openSurfaces.splice(index, 1);

    // Whatever was saved inside this surface is about to vanish: hand our own target on.
    for (const other of openSurfaces) {
        if (other.savedIn !== entry) continue;
        other.saved = entry.saved;
        other.savedIn = entry.savedIn;
    }

    const active = document.activeElement;
    // The user (or a menu item) moved focus elsewhere: never touch it.
    if (active && active !== document.body && !entry.surface.root.contains(active)) return;
    if (covered) return; // the surface above owns the keyboard

    const dialog = [...openSurfaces].reverse().find((other) => other.surface.focusFirst);
    const target = entry.saved;
    const allowed = target?.isConnected && (!dialog || openSurfaces
        .slice(openSurfaces.indexOf(dialog))
        .some((other) => other.surface.root.contains(target)));
    if (target && allowed) restoreFocus(target);
    else if (dialog) asRestore(() => dialog.surface.focusFirst?.());
}
