import { t } from "../../../shared/i18n/t";
import { app } from "../../api/app";
import { htmlToClipboard } from "../../api/clipboard";
import { EditorId } from "../../../shared/editor-ids";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { MarkdownBlockActionsView } from "./MarkdownBlockActionsView";
import type { Element } from "hast";
import type { MarkdownRenderContext } from "./MarkdownBlockView";

/** Attributes a copied cell keeps; everything else (classes, ids, styles) is preview-only. */
const KEPT_CELL_ATTRIBUTES = new Set(["colspan", "rowspan", "align"]);
// Inline style of copied cells. A literal color on purpose: the markup is pasted into other apps
// (Word, Teams, Outlook), where Persephone's theme variables do not exist.
const CELL_STYLE = "border:1px solid #999;padding:4px 8px;vertical-align:top";

function tableRows(table: HTMLTableElement): HTMLTableCellElement[][] {
    return Array.from(table.rows, (row) => Array.from(row.cells));
}

/** Cell text as it reads on screen: line breaks become spaces, so each cell stays one value. */
function cellText(cell: HTMLTableCellElement): string {
    return (cell.innerText || cell.textContent || "").replace(/\s*\n\s*/g, " ").trim();
}

function csvValue(value: string): string {
    return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, "\"\"")}"` : value;
}

/** RFC 4180 CSV, for the Grid editor. */
export function tableToCsv(table: HTMLTableElement): string {
    return tableRows(table).map((cells) => cells.map((cell) => csvValue(cellText(cell))).join(",")).join("\r\n");
}

/** Tab-separated text: what Excel and other spreadsheets split into cells on a plain-text paste. */
function tableToTsv(table: HTMLTableElement): string {
    return tableRows(table).map((cells) => cells.map((cell) => cellText(cell).replace(/\t/g, " ")).join("\t")).join("\r\n");
}

/** Standalone table markup with inline borders, so Word, Teams and Outlook show the grid lines. */
function tableToHtml(table: HTMLTableElement): string {
    const copy = table.cloneNode(true) as HTMLTableElement;
    // Search highlights are preview decoration, not content.
    for (const mark of copy.querySelectorAll(".highlighted-text")) mark.replaceWith(...Array.from(mark.childNodes));
    for (const element of [copy, ...copy.querySelectorAll("*")]) {
        const align = element.getAttribute("align") ?? (element as HTMLElement).style?.textAlign;
        for (const name of element.getAttributeNames()) {
            if (name === "href" || KEPT_CELL_ATTRIBUTES.has(name)) continue;
            element.removeAttribute(name);
        }
        if (element instanceof HTMLTableCellElement) {
            element.setAttribute("style", align ? `${CELL_STYLE};text-align:${align}` : CELL_STYLE);
        }
    }
    copy.setAttribute("style", "border-collapse:collapse");
    return copy.outerHTML;
}

interface TableBlockProps {
    node: Element;
    context: MarkdownRenderContext;
}

/** A rendered Markdown table with a hover toolbar: Copy (HTML + tab-separated text) and Open in Grid editor. */
class TableBlockView extends VanillaView<TableBlockProps> {
    public constructor(props: TableBlockProps) {
        const root = document.createElement("div");
        root.className = "table-block-wrapper";
        super(props, root);
    }

    protected onMount(): void {
        const { node, context } = this.props;
        const table = context.renderElement("table", node.properties, node.children, "html") as HTMLTableElement;
        const actions = this.child(new MarkdownBlockActionsView({
            actions: [
                { kind: "copy", title: t("menus.copy"), run: () => htmlToClipboard(tableToHtml(table), tableToTsv(table)) },
                { kind: "open", title: t("logView.openInGridEditor"), run: () => this.openInGrid(table) },
            ],
        }));
        actions.mount();
        this.root.append(table, actions.root);
    }

    private openInGrid(table: HTMLTableElement): void {
        app.pages.lifecycle.addEditorPage(EditorId.gridCsv, "csv", "table.csv", tableToCsv(table), {
            csvWithColumns: true,
            csvDelimiter: ",",
            csvDelimiterChosen: true,
        });
    }
}

export function createTableBlockNode(node: Element, context: MarkdownRenderContext): Node {
    const view = new TableBlockView({ node, context });
    context.track(view);
    return view.root;
}
