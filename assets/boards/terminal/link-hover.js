// The only owner of the tooltip that shows the real target of an OSC 8 link.
const MAX_SHOWN = 300;
let box = null;

/** The real target, next to the pointer. `href` shows punycode hosts and encoded direction marks. */
export function showLinkHover(event, url) {
  if (!box) {
    box = document.createElement("div");
    box.id = "link-hover";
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
  const below = event.clientY + 18;
  box.style.left = `${Math.max(8, Math.min(event.clientX, window.innerWidth - width - 8))}px`;
  box.style.top = `${below + height <= window.innerHeight - 8 ? below : Math.max(8, event.clientY - height - 10)}px`;
}

export function hideLinkHover() {
  if (box) box.hidden = true;
}
