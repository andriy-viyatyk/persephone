import { Splitter } from "@persephone-ui/core";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { nameElement } from "../../uikit/shared/name-element";

/** The header of a panel: its title, and what follows it. */
export function createPanelHeader(title: string, ...rest: Element[]): HTMLElement {
    const header = document.createElement("header");
    header.className = "pk-panel-header";
    const text = document.createElement("span");
    text.className = "pk-panel-title";
    text.textContent = title;
    header.append(text, ...rest);
    return header;
}

/** The panel at the left with everything the server offers; `name` is that of the tab, such as "tools". */
export function createListPanel(name: string, width: number, header: HTMLElement, list: Element): HTMLElement {
    return createPanelElement({ name: `mcp-${name}-sidebar`, surface: true, direction: "column", flex: `0 0 ${width}px` }, [header, list]);
}

/** The panel beside it, with what is selected there. */
export function createDetailPanel(name: string): HTMLElement {
    return createPanelElement({ name: `mcp-${name}-content`, surface: true, direction: "column", flex: "1 1 0", minWidth: 0 });
}

export function createListSplitter(name: string, width: number): Splitter {
    return nameElement(new Splitter({ size: width, min: 120, minOther: 200 }), "splitter", `mcp-${name}-splitter`);
}
