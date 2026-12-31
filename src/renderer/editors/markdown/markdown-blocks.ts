import { t } from "../../../shared/i18n/t";
import { EditorId } from "../../../shared/editor-ids";
import { app } from "../../api/app";
import { htmlToClipboard, toClipboard } from "../../api/clipboard";
import { imageElementToPngBlob } from "../../core/utils/image-raster";
import { monacoLanguages } from "../../core/utils/monaco-languages";
import { knowsLanguage, type BlockButton, type Highlighter, type MarkdownBlock } from "../../controls/kit-markdown";
import { MermaidDiagramView } from "../mermaid/MermaidDiagramView";
import { ColorizedCodeView } from "../shared/ColorizedCodeView";
import { copyPngBlobToClipboard } from "../shared/image-actions";

/** The blocks that Persephone draws, for the kit's viewer. */
export const diagramBlocks = {
    mermaid: (code: string): MermaidDiagramView => new MermaidDiagramView({ code }),
};

/** Azure DevOps wikis write a diagram as `::: mermaid … :::`. */
const MERMAID_CONTAINER_RE = /^:::[ \t]+mermaid[ \t]*\r?\n([\s\S]*?)\r?\n:::[ \t]*(?=\r?\n|$)/gm;

export function containersToFences(text: string): string {
    if (!text.includes(":::")) return text;
    return text.replace(MERMAID_CONTAINER_RE, (_, code: string) => `\`\`\`mermaid\n${code}\n\`\`\``);
}

const monacoIds = new Map<string, string>();
for (const { id, aliases } of monacoLanguages) {
    for (const name of [id, ...aliases]) monacoIds.set(name.toLowerCase(), id);
}

/** Monaco colours the languages that the kit doesn't know, such as Terraform or Scala. */
export const highlightByMonaco: Highlighter = (code, language) => {
    const id = knowsLanguage(language) ? undefined : monacoIds.get(language.toLowerCase());
    return id ? new ColorizedCodeView({ code, language: id }).mount() : undefined;
};

export async function copyBlock(block: MarkdownBlock): Promise<void> {
    const diagram = block.kind === "own" ? block.element.querySelector("img") : undefined;
    if (diagram) return copyPngBlobToClipboard(await imageElementToPngBlob(diagram));
    if (block.toPng) return copyPngBlobToClipboard(await block.toPng());
    if (block.html !== undefined) return htmlToClipboard(block.html, block.text);
    toClipboard(block.text);
}

function openButton(title: string, onClick: () => void | Promise<void>): BlockButton {
    return { icon: "open-link", name: "md-block-open", label: title, onClick };
}

/** "Open in …" of a block. `openLink` opens the address of an image. */
export function blockButtonsOf(block: MarkdownBlock, openLink: (url: string) => Promise<void>): BlockButton[] {
    if (block.kind === "table") {
        return [openButton(t("logView.openInGridEditor"), () => {
            app.pages.lifecycle.addEditorPage(EditorId.gridCsv, "csv", "table.csv", block.csv ?? "", {
                csvWithColumns: true,
                csvDelimiter: ",",
                csvDelimiterChosen: true,
            });
        })];
    }
    if (block.kind === "image" && !/^(data:|blob:)/i.test(block.text)) {
        return [openButton(t("editors.openInNewTabLower"), () => openLink(block.text))];
    }
    if (block.kind === "own") {
        return [openButton(t("editors.openInEditor"), async () => {
            await app.capabilities.invoke("content.view", {
                representation: "mermaid",
                content: block.text,
                language: "mermaid",
                title: t("editors.mermaidDiagram"),
            });
        })];
    }
    return [];
}
