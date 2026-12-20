// Persephone's check icon (16px), marking the default shell.
const CHECK_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill-rule="evenodd" clip-rule="evenodd" '
  + 'd="M13.8494 3.15816C14.0502 3.36905 14.0502 3.71095 13.8494 3.92184L6.30651 11.8418C6.10567 12.0527 5.78004 '
  + '12.0527 5.5792 11.8418L2.15063 8.24184C1.94979 8.03095 1.94979 7.68905 2.15063 7.47816C2.35147 7.26728 2.6771 '
  + '7.26728 2.87794 7.47816L5.94286 10.6963L13.1221 3.15816C13.3229 2.94728 13.6485 2.94728 13.8494 3.15816Z" '
  + 'fill="currentColor"/></svg>';

let closeOpenMenu = null;

/**
 * Shows a dropdown of shells under `anchor` and resolves to the chosen shell, or null when it is dismissed
 * (Escape, a click elsewhere, the frame losing focus or resizing). One click on an item opens it.
 */
export function showShellMenu(anchor, shells, defaultId) {
  closeOpenMenu?.();
  return new Promise((resolve) => {
    const menu = document.createElement("div");
    menu.className = "shell-menu";
    menu.setAttribute("role", "menu");
    const items = shells.map((shell) => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "shell-menu-item";
      item.setAttribute("role", "menuitem");
      const check = document.createElement("span");
      check.className = "shell-menu-check";
      if (shell.id === defaultId) check.innerHTML = CHECK_SVG;
      const label = document.createElement("span");
      label.textContent = shell.label;
      item.append(check, label);
      item.addEventListener("click", () => finish(shell));
      menu.append(item);
      return item;
    });

    const onPointerDown = (event) => {
      // A press on the menu's own button is left to its click, which closes the menu (closeShellMenu).
      if (!menu.contains(event.target) && !anchor.contains(event.target)) finish(null);
    };
    const onKey = (event) => {
      const index = items.indexOf(document.activeElement);
      if (event.key === "Escape") {
        event.preventDefault();
        finish(null);
        anchor.focus();
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        items[(index + step + items.length) % items.length].focus();
      } else if (event.key === "Tab") {
        finish(null);
      }
    };
    const onDismiss = () => finish(null);

    function finish(shell) {
      if (closeOpenMenu !== finishNull) return;
      closeOpenMenu = null;
      menu.remove();
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onDismiss);
      window.removeEventListener("resize", onDismiss);
      resolve(shell);
    }
    const finishNull = () => finish(null);
    closeOpenMenu = finishNull;

    document.body.append(menu);
    const box = anchor.getBoundingClientRect();
    const left = Math.max(4, Math.min(box.left, window.innerWidth - menu.offsetWidth - 4));
    const below = box.bottom + 2;
    const top = below + menu.offsetHeight <= window.innerHeight - 4 ? below : Math.max(4, box.top - menu.offsetHeight - 2);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;

    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onDismiss);
    window.addEventListener("resize", onDismiss);
    items[0]?.focus();
  });
}

/** Closes the shell menu if it is open; a second click on its button toggles it closed. */
export function closeShellMenu() {
  if (!closeOpenMenu) return false;
  closeOpenMenu();
  return true;
}
