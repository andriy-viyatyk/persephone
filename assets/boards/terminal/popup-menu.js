let closeOpenMenu = null;

/**
 * Shows one popup menu and resolves to the `value` of the chosen item, or null when it is dismissed (Escape, a click
 * elsewhere, the frame losing focus or resizing). One menu is open at a time.
 *
 * `items`: { label, value, disabled?, icon? }; `icon` is SVG markup, and a menu where no item names one has no icon column.
 * Place it with `anchor` (under that button) or `point` ({ x, y }, a right click). `onEscape` puts the focus back.
 */
export function showPopupMenu({ items, anchor, point, onEscape }) {
  closeOpenMenu?.();
  return new Promise((resolve) => {
    const menu = document.createElement("div");
    menu.className = "popup-menu";
    menu.setAttribute("role", "menu");
    const hasIcons = items.some((item) => item.icon !== undefined);
    const buttons = items.map((item) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "popup-menu-item";
      button.setAttribute("role", "menuitem");
      button.disabled = Boolean(item.disabled);
      if (hasIcons) {
        const icon = document.createElement("span");
        icon.className = "popup-menu-icon";
        if (item.icon) icon.innerHTML = item.icon;
        button.append(icon);
      }
      const label = document.createElement("span");
      label.textContent = item.label;
      button.append(label);
      button.addEventListener("click", () => finish(item.value));
      menu.append(button);
      return button;
    });
    const enabled = buttons.filter((button) => !button.disabled);

    const onPointerDown = (event) => {
      // A press on the menu's own button is left to its click, which closes the menu (closePopupMenu).
      if (!menu.contains(event.target) && !anchor?.contains(event.target)) finish(null);
    };
    const onKey = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        finish(null);
        onEscape?.();
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const index = enabled.indexOf(document.activeElement);
        const step = event.key === "ArrowDown" ? 1 : -1;
        enabled[(index + step + enabled.length) % enabled.length]?.focus();
      } else if (event.key === "Tab") {
        finish(null);
      }
    };
    const onDismiss = () => finish(null);

    function finish(value) {
      if (closeOpenMenu !== finishNull) return;
      closeOpenMenu = null;
      menu.remove();
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onDismiss);
      window.removeEventListener("resize", onDismiss);
      resolve(value);
    }
    const finishNull = () => finish(null);
    closeOpenMenu = finishNull;

    // A right click on the menu itself must not open Persephone's own menu over it.
    menu.addEventListener("contextmenu", (event) => event.preventDefault());
    document.body.append(menu);
    const box = anchor?.getBoundingClientRect();
    const x = box ? box.left : point.x;
    const below = box ? box.bottom + 2 : point.y;
    const above = (box ? box.top - 2 : point.y) - menu.offsetHeight;
    const left = Math.max(4, Math.min(x, window.innerWidth - menu.offsetWidth - 4));
    const top = below + menu.offsetHeight <= window.innerHeight - 4 ? below : Math.max(4, above);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;

    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onDismiss);
    window.addEventListener("resize", onDismiss);
    enabled[0]?.focus();
  });
}

/** Closes the popup menu if one is open; a second click on a menu's button toggles it closed. */
export function closePopupMenu() {
  if (!closeOpenMenu) return false;
  closeOpenMenu();
  return true;
}
