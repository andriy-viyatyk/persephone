// The only owner of the tooltip that shows the real target of an OSC 8 link. It looks like a tooltip of the kit, which needs an element
// to stand at: a link in a terminal is none.
const MAX_SHOWN = 300;
/** From the mouse, and from the edges of the window, in pixels. */
const BELOW_MOUSE = 18;
const ABOVE_MOUSE = 10;
const MARGIN = 8;
let box = null;

/** The real target, next to the pointer. `href` shows punycode hosts and encoded direction marks. */
export function showLinkHover(event, url) {
  if (!box) {
    box = document.createElement("div");
    box.id = "link-hover";
    box.className = "pk-floating pk-tooltip";
    document.body.append(box);
  }
  let target = url;
  try { target = new URL(url).href; } catch { /* Shown as printed. */ }
  box.textContent = target.length > MAX_SHOWN ? `${target.slice(0, MAX_SHOWN)}…` : target;
  // Measured at the left edge, so an old position near the right edge does not narrow the box.
  box.style.left = "0px";
  box.style.top = "0px";
  box.hidden = false;
  const { width, height } = box.getBoundingClientRect();
  const below = event.clientY + BELOW_MOUSE;
  const isBelow = below + height <= window.innerHeight - MARGIN;
  box.style.left = `${Math.max(MARGIN, Math.min(event.clientX, window.innerWidth - width - MARGIN))}px`;
  box.style.top = `${isBelow ? below : Math.max(MARGIN, event.clientY - height - ABOVE_MOUSE)}px`;
}

export function hideLinkHover() {
  if (box) box.hidden = true;
}
