import type { SvgIconProps } from "../theme/icons";
import { getIcon } from "../theme/icon-registry";
import type { IconName } from "../theme/icon-registry";

// A registry name or a freshly built DOM node. Admitting `Node` here lets callers hand over a
// built SVG without an `as unknown as` cast at every site.
export type IconRef = IconName | Node;

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

/** The visible cross used when external data contains an unknown icon name. */
function createIconPlaceholderElement(): SVGElement {
    const element = document.createElementNS(SVG_NAMESPACE, "svg");
    element.setAttribute("viewBox", "0 0 24 24");
    element.setAttribute("width", "24");
    element.setAttribute("height", "24");
    element.setAttribute("data-icon-placeholder", "true");
    element.innerHTML = "<path d=\"M6 6L18 18M18 6L6 18\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\"/>";
    return element;
}

export function isIconName(value: string): value is IconName {
    return getIcon(value) !== undefined;
}

/** For a component of the kit, whose icons are elements or names of its own: an icon of Persephone, by its name or as it is. */
export function iconElementOf(icon: unknown): Element | undefined {
    if (icon instanceof Element) return icon;
    if (typeof icon !== "string") return undefined;
    return isIconName(icon) ? createIconElement(icon) : createIconPlaceholderElement();
}

export function createIconElement(name: IconName, props?: SvgIconProps): SVGElement {
    const Icon = getIcon(name);
    if (!Icon) {
        throw new Error(`Icon registry invariant violated for "${name}".`);
    }

    return Icon.createElement(props);
}
