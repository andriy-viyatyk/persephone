import { t } from "../../../shared/i18n/t";
import { createComponentModelDriver, TComponentModel, type ComponentModelDriver } from "../../core/state/model";
import { monacoLanguages } from "../../core/utils/monaco-languages";
import { toClipboard } from "../../api/clipboard";
import { app } from "../../api/app";
import { renderMermaidSvg, svgToDataUrl } from "../mermaid/render-mermaid";
import { copyPngBlobToClipboard } from "../shared/image-actions";
import { ColorizedCodeView, type ColorizedCodeProps } from "../shared/ColorizedCodeView";
import { errMessage } from "../../../shared/utils";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { MarkdownBlockActionsView } from "./MarkdownBlockActionsView";
import { hastText } from "./hast-dom";
import { canRenderDiagrams } from "./markdown-sanitize";
import type { Element } from "hast";
import type { MarkdownRenderContext } from "./MarkdownBlockView";

// Build reverse lookup: alias/id (lowercase) → Monaco language ID
// e.g., "ts" → "typescript", "js" → "javascript", "py" → "python", "bash" → "shell"
const languageAliasMap = new Map<string, string>();
for (const lang of monacoLanguages) {
    languageAliasMap.set(lang.id.toLowerCase(), lang.id);
    for (const alias of lang.aliases) {
        languageAliasMap.set(alias.toLowerCase(), lang.id);
    }
}
// Extra markdown-common aliases not in Monaco's list
languageAliasMap.set("bash", "shell");
languageAliasMap.set("dockerfile", "dockerfile");
languageAliasMap.set("jsonc", "json");
languageAliasMap.set("tsx", "typescript");
languageAliasMap.set("jsx", "javascript");

function resolveLanguage(className?: string): string | undefined {
    if (!className) return undefined;
    const match = className.match(/language-(\S+)/);
    if (!match) return undefined;
    return languageAliasMap.get(match[1].toLowerCase());
}

/** Check if a className contains language-mermaid. */
function isMermaidLanguage(className?: string): boolean {
    if (!className) return false;
    const match = className.match(/language-(\S+)/);
    return match?.[1].toLowerCase() === "mermaid";
}

function classNameValue(value: unknown): string | undefined {
    if (typeof value === "string") return value;
    if (Array.isArray(value)) return value.join(" ");
    return undefined;
}

function codeClassName(node: Element): string | undefined {
    return classNameValue(node.properties?.className);
}

function codeNodeText(node: Element | undefined): string {
    return node ? hastText(node).replace(/\n$/, "") : "";
}

export function createCodeBlockNode(
    node: Element,
    context: MarkdownRenderContext,
): Node {
    const properties = context.toDomProperties(node.properties, "html");
    const language = resolveLanguage(classNameValue(properties.className));
    if (!language) {
        return context.renderElement("code", node.properties, node.children, "html");
    }

    const view = new ColorizedCodeView({
        ...properties,
        code: codeNodeText(node),
        language,
    } as ColorizedCodeProps);
    context.track(view);
    return view.root;
}

// Copy an <img> element to clipboard as PNG
export async function copyImageToClipboard(img: HTMLImageElement): Promise<void> {
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(img, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/png")
    );
    if (!blob) return;
    await copyPngBlobToClipboard(blob);
}

interface MermaidBlockProps {
    code: string;
    lightMode: boolean;
}

interface MermaidState {
    svgUrl: string | null;
    error: string;
}

const defaultMermaidState: MermaidState = { svgUrl: null, error: "" };

class MermaidModel extends TComponentModel<MermaidState, MermaidBlockProps> {
    private renderGeneration = 0;
    private started = false;

    setSvgUrl = (svgUrl: string | null): void => this.state.update((s) => { s.svgUrl = svgUrl; });
    setError = (error: string): void => this.state.update((s) => { s.error = error; });

    setProps = (props: MermaidBlockProps): void => {
        if (this.started) this.render(props);
    };

    start = (): void => {
        this.started = true;
        this.render(this.props);
    };

    private render(props: MermaidBlockProps): void {
        const generation = ++this.renderGeneration;
        this.setSvgUrl(null);
        this.setError("");
        queueMicrotask(() => {
            if (!this.isLive || generation !== this.renderGeneration) return;
            void renderMermaidSvg(props.code, props.lightMode)
                .then((svg) => {
                    if (!this.isLive || generation !== this.renderGeneration) return;
                    this.setSvgUrl(svgToDataUrl(svg, undefined, true));
                })
                .catch((error: unknown) => {
                    if (!this.isLive || generation !== this.renderGeneration) return;
                    this.setError(errMessage(error, "Failed to render diagram"));
                    this.setSvgUrl(null);
                });
        });
    };

    dispose = (): void => {
        this.renderGeneration += 1;
    };
}

type MermaidMode = "error" | "loading" | "diagram";

export class MermaidBlockView extends VanillaView<MermaidBlockProps> {
    private readonly driver: ComponentModelDriver<MermaidState, MermaidBlockProps, MermaidModel>;
    private image: HTMLImageElement | undefined;
    private actions: MarkdownBlockActionsView | undefined;
    private mode: MermaidMode | undefined;

    public constructor(props: MermaidBlockProps) {
        super(props, document.createElement("div"));
        this.driver = createComponentModelDriver(props, MermaidModel, defaultMermaidState);
    }

    protected onMount(): void {
        this.createControls();
        this.driver.mount();
        this.driver.model.start();
        this.bind(this.driver.model.state, (state) => state, (state) => this.applyState(state));
    }

    protected onUpdate(props: MermaidBlockProps): void {
        this.driver.update(props);
    }

    protected onDispose(): void {
        this.driver.dispose();
    }

    private applyState(state: MermaidState): void {
        if (state.error) {
            if (this.mode === "error") {
                this.root.replaceChildren(document.createTextNode(state.error));
                return;
            }
            this.mode = "error";
            this.root.className = "mermaid-error";
            this.root.replaceChildren(document.createTextNode(state.error));
            return;
        }

        if (!state.svgUrl) {
            if (this.mode === "loading") return;
            this.mode = "loading";
            this.root.className = "mermaid-diagram mermaid-loading";
            this.root.replaceChildren(document.createTextNode(t("logView.rendering")));
            return;
        }

        if (this.mode !== "diagram") {
            const image = this.image;
            const actions = this.actions;
            if (!image || !actions) return;
            this.mode = "diagram";
            this.root.className = "mermaid-diagram";
            this.root.replaceChildren(image, actions.root);
        }

        if (this.image && this.image.src !== state.svgUrl) this.image.src = state.svgUrl;
    }

    private createControls(): void {
        const image = document.createElement("img");
        image.alt = t("editors.mermaidDiagram");
        this.image = image;
        this.actions = this.child(new MarkdownBlockActionsView({
            actions: [
                { kind: "copy", title: t("menus.copy"), run: () => copyImageToClipboard(image) },
                { kind: "open", title: t("editors.openInEditor"), run: this.openInEditor },
            ],
        }));
        this.actions.mount();
    }

    private readonly openInEditor = async (): Promise<void> => {
        await app.capabilities.invoke("content.view", {
            representation: "mermaid",
            content: this.props.code,
            language: "mermaid",
            title: t("editors.mermaidDiagram"),
        });
    };
}

interface CodePreBlockProps {
    node: Element;
    context: MarkdownRenderContext;
}

/** Fenced code wrapper with a hover Copy button. */
class CodePreBlockView extends VanillaView<CodePreBlockProps> {
    public constructor(props: CodePreBlockProps) {
        const root = document.createElement("div");
        root.className = "code-block-wrapper";
        super(props, root);
    }

    protected onMount(): void {
        const pre = document.createElement("pre");
        this.props.context.applyProperties(pre, this.props.node.properties, "html");
        const codeNode = this.props.node.children.find((child): child is Element => child.type === "element");
        if (codeNode) pre.append(this.props.context.renderNode(codeNode, "html"));
        const actions = this.child(new MarkdownBlockActionsView({
            // Copy the fenced source: the highlighted DOM breaks lines with <br>, which textContent drops.
            actions: [{ kind: "copy", title: t("menus.copy"), run: () => toClipboard(codeNodeText(codeNode)) }],
        }));
        actions.mount();
        this.root.append(pre, actions.root);
    }
}

export function createPreBlockNode(
    node: Element,
    mermaidLightMode: boolean,
    context: MarkdownRenderContext,
): Node {
    const codeNode = node.children.find((child): child is Element => child.type === "element");
    const className = codeClassName(codeNode ?? node);
    if (isMermaidLanguage(className) && canRenderDiagrams(context.origin)) {
        const view = new MermaidBlockView({
            code: codeNodeText(codeNode),
            lightMode: mermaidLightMode,
        });
        context.track(view);
        return view.root;
    }

    const view = new CodePreBlockView({ node, context });
    context.track(view);
    return view.root;
}
