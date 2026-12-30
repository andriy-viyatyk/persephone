import { showPopupMenu } from "./popup-menu.js";

// Persephone's check icon (16px), marking the default shell.
const CHECK_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill-rule="evenodd" clip-rule="evenodd" '
  + 'd="M13.8494 3.15816C14.0502 3.36905 14.0502 3.71095 13.8494 3.92184L6.30651 11.8418C6.10567 12.0527 5.78004 '
  + '12.0527 5.5792 11.8418L2.15063 8.24184C1.94979 8.03095 1.94979 7.68905 2.15063 7.47816C2.35147 7.26728 2.6771 '
  + '7.26728 2.87794 7.47816L5.94286 10.6963L13.1221 3.15816C13.3229 2.94728 13.6485 2.94728 13.8494 3.15816Z" '
  + 'fill="currentColor"/></svg>';

/** Shows the dropdown of shells under `anchor` and resolves to the chosen shell, or null when it is dismissed. */
export function showShellMenu(anchor, shells, defaultId) {
  return showPopupMenu({
    anchor,
    onEscape: () => anchor.focus(),
    items: shells.map((shell) => ({
      label: shell.label,
      value: shell,
      icon: shell.id === defaultId ? CHECK_SVG : "",
    })),
  });
}
