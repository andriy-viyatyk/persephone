import { createContentsElement } from "../../view/create-contents-element";
import { createPanelElement } from "../../controls/panel-style";
import { t } from "../../../shared/i18n/t";
import { createTextElement } from "../../controls/text-style";
import { ButtonView } from "../../controls/ButtonView";
import { Splitter, List, type SplitterSize } from "@persephone-ui/core";
import { nameElement } from "../../view/name-element";
import { createListPanel, createListSplitter, createPanelHeader } from "./mcp-panels";

import { TagView } from "../../controls/TagView";
import { SubtreeSwap } from "../../view/subtree-swap";
import { VanillaView } from "../../view/vanilla-view";
import { ToolArgFormView } from "./ToolArgForm";
import { ToolResultView } from "./ToolResultView";
import type { McpInspectorEditorModel } from "./McpInspectorEditorModel";
import type { McpToolInfo, McpToolsPanelState } from "./McpToolsModel";
import "./mcp-inspector.css";

const LIST_WIDTH = 200;
const RESULT_HEIGHT = "30%";

export interface ToolsPanelProps { model: McpInspectorEditorModel; }

export class ToolsPanelView extends VanillaView<ToolsPanelProps> {
    private countTag: TagView | undefined;
    private list: List | undefined;
    private detailSwap: SubtreeSwap<string> | undefined;
    private detail: ToolsDetailView | undefined;
    private detailKey = "";
    /** Each tool has a detail view of its own; the size that the user has given to the result stays for the next one. */
    private resultSize: SplitterSize = RESULT_HEIGHT;

    public constructor(props: ToolsPanelProps) {
        super(props, createPanelElement({ name: "mcp-tools-panel", direction: "row", flex: true, overflow: "hidden" }));
    }

    protected onMount(): void {
        this.listen(this.root, "keydown", this.onKeyDown);
        this.countTag = this.child(new TagView({ label: "0" }));
        this.list = nameElement(this.child(new List({ compact: true, label: t("tools.mcpTools"), onChange: (name) => this.props.model.tools.selectTool(String(name)) })), "list", "mcp-tools-list");
        const sidebar = createListPanel("tools", LIST_WIDTH, createPanelHeader(t("tools.mcpTools"), this.countTag.root), this.list.root);
        const splitter = this.child(createListSplitter("tools", LIST_WIDTH));
        const detailHost = createContentsElement();
        this.root.append(sidebar, splitter.root, detailHost);
        this.countTag.mount(); this.list.mount(); splitter.mount();
        this.detailSwap = new SubtreeSwap(detailHost); this.own(() => this.detailSwap.dispose());
        this.bind(this.props.model.tools.state, (state) => state, this.sync);
    }

    protected onUpdate(_props: ToolsPanelProps): void {}

    private readonly sync = (state: McpToolsPanelState): void => {
        this.countTag.update({ label: String(state.tools.length) });
        this.list.update({
            items: state.tools.map((tool) => ({ value: tool.name, label: tool.name })),
            value: state.selectedToolName ?? null,
        });
        const tool = state.tools.find((item) => item.name === state.selectedToolName);
        const key = tool ? `tool:${tool.name}` : "empty";
        if (this.detail && this.detailKey === key) {
            this.detail.update(this.detailProps(tool));
            return;
        }
        this.detail = undefined; this.detailKey = key;
        let created: { mount: () => HTMLElement } | undefined;
        this.detailSwap.set(key, () => { if (!tool) { const view = new EmptyToolsView({ model: this.props.model }); created = view; return view; } const view = new ToolsDetailView(this.detailProps(tool)); this.detail = view; created = view; return view; });
        created?.mount();
    };

    private detailProps(tool: McpToolInfo | undefined): ToolsDetailProps {
        return { model: this.props.model, tool, resultSize: this.resultSize, onResultSize: (size) => { this.resultSize = size; } };
    }
    private readonly onKeyDown = (event: KeyboardEvent): void => { if (event.key === "Enter" && event.ctrlKey) void this.props.model.tools.callTool(); };
}

interface ToolsDetailProps {
    model: McpInspectorEditorModel;
    tool: McpToolInfo | undefined;
    /** Of the panel with the result, when the view is made. */
    resultSize: SplitterSize;
    onResultSize: (size: SplitterSize) => void;
}
class ToolsDetailView extends VanillaView<ToolsDetailProps> {
    private args: ToolArgFormView | undefined;
    private resultSwap: SubtreeSwap<string> | undefined;
    private resultView: ToolResultView | undefined;
    private resultKey = "";
    private top: HTMLDivElement | undefined;
    private topHeader: HTMLElement | undefined;
    private annotationHost: HTMLDivElement | undefined;
    private annotationViews: TagView[] = [];
    private bottom: HTMLDivElement | undefined;
    private splitter: Splitter | undefined;
    private resultButton: ButtonView | undefined;

    public constructor(props: ToolsDetailProps) { super(props, createPanelElement({ name: "mcp-tools-detail", direction: "column", flex: true, overflow: "hidden" })); }
    protected onMount(): void {
        this.top = createPanelElement({ name: "mcp-tool-arguments", surface: true, direction: "column", flex: "1 1 0", minHeight: 0 });
        this.annotationHost = createPanelElement({ direction: "row", gap: "sm", shrink: false });
        this.topHeader = createPanelHeader("", this.annotationHost);
        this.listen(this.topHeader, "dblclick", () => this.toggleResult("30%"));
        this.top.append(this.topHeader);
        this.args = this.child(new ToolArgFormView({ schema: this.props.tool?.inputSchema || { type: "object" }, args: {}, onArgChange: this.props.model.tools.setToolArg }));
        const argsPanel = createPanelElement({ direction: "column", flex: true, overflow: "auto", padding: "lg", gap: "lg" }); argsPanel.append(this.args.root); this.args.mount(); this.top.append(argsPanel);
        this.root.append(this.top);
        this.splitter = nameElement(this.child(new Splitter({
            size: this.props.resultSize, defaultSize: RESULT_HEIGHT, resizes: "after", onChange: this.props.onResultSize,
        })), "splitter", "mcp-tools-result-splitter");
        this.bottom = createPanelElement({ name: "mcp-tool-result", surface: true, direction: "column", flex: `0 0 ${RESULT_HEIGHT}` });
        this.resultButton = this.child(new ButtonView({ name: "mcp-call-tool", variant: "primary", size: "small", onClick: () => void this.props.model.tools.callTool() }));
        this.resultButton.root.classList.add("pk-push");
        const bottomHeader = createPanelHeader(t("tools.mcpResult"), this.resultButton.root);
        this.listen(bottomHeader, "dblclick", () => this.toggleResult("70%"));
        this.root.append(this.splitter.root); this.splitter.mount(); this.resultButton.mount(); this.bottom.append(bottomHeader);
        const resultHost = createPanelElement({ direction: "column", flex: true, overflow: "hidden", paddingX: "lg", paddingY: "md" });
        const resultBranchHost = document.createElement("div"); resultBranchHost.style.display = "contents"; resultHost.append(resultBranchHost); this.bottom.append(resultHost); this.root.append(this.bottom);
        this.resultSwap = new SubtreeSwap(resultBranchHost); this.own(() => this.resultSwap.dispose());
        this.sync(this.props);
    }
    protected onUpdate(props: ToolsDetailProps): void { this.sync(props); }
    protected onDispose(): void { this.resultView = undefined; }
    private sync(props: ToolsDetailProps): void {
        if (!props.tool) { this.root.replaceChildren(createPanelElement({ flex: true, align: "center", justify: "center" }, [createTextElement(props.model.tools.state.get().tools.length === 0 ? t("tools.mcpNoTools") : t("tools.mcpSelectTool"), { size: "md", color: "light" })])); return; }
        const state = props.model.tools.state.get();
        this.args.update({ schema: props.tool.inputSchema, args: state.toolArgs, onArgChange: props.model.tools.setToolArg, disabled: state.toolCallLoading });
        this.updateHeader(props.tool, state);
        const result = state.toolResult;
        const key = result ? "result" : "empty";
        if (this.resultView && this.resultKey === key && result) { this.resultView.update({ result }); return; }
        this.resultView = undefined; this.resultKey = key;
        let createdView: { mount: () => HTMLElement } | undefined;
        let createdBranch: { mount: () => HTMLElement } | undefined;
        this.resultSwap.set(result ? "result" : "empty", () => {
            if (result) { const view = new ToolResultView({ result }); createdView = view; this.resultView = view; return view; }
            const view = new EmptyResultView(); createdBranch = view; return view;
        });
        (createdView ?? createdBranch)?.mount();
    }
    private updateHeader(tool: McpToolInfo, state: McpToolsPanelState): void {
        this.topHeader.firstElementChild.textContent = tool.name;
        this.annotationViews.forEach((tag) => this.releaseChild(tag));
        this.annotationViews = [];
        if (tool.annotations?.readOnlyHint) { const tag = this.child(new TagView({ label: t("tools.mcpReadOnly") })); this.annotationViews.push(tag); this.annotationHost.append(tag.root); tag.mount(); }
        if (tool.annotations?.destructiveHint) { const tag = this.child(new TagView({ label: t("tools.mcpDestructive"), tone: "danger" })); this.annotationViews.push(tag); this.annotationHost.append(tag.root); tag.mount(); }
        this.resultButton.update({ name: "mcp-call-tool", variant: "primary", size: "small", onClick: () => void this.props.model.tools.callTool(), disabled: state.toolCallLoading, children: state.toolCallLoading ? t("tools.mcpCalling") : t("tools.mcpCallTool") });
    }
    /** A double click on a header gives its panel more room; the next one takes it back. */
    private toggleResult(size: "30%" | "70%"): void {
        if (!this.splitter) return;
        const next = this.splitter.size === size ? (size === "30%" ? "70%" : "30%") : size;
        this.splitter.update({ size: next });
        this.props.onResultSize(next);
    }
}

class EmptyResultView extends VanillaView<Record<string, never>> {
    public constructor() { super({}, createPanelElement({ flex: true, align: "center", justify: "center" }, [createTextElement(t("tools.mcpClickCallTool"), { size: "sm", color: "light" })])); }
}

class EmptyToolsView extends VanillaView<{ model: McpInspectorEditorModel }> {
    public constructor(props: { model: McpInspectorEditorModel }) { super(props, createPanelElement({ surface: true, flex: true, align: "center", justify: "center", overflow: "auto" })); }
    protected onMount(): void { const state = this.props.model.tools.state.get(); this.root.append(createTextElement(state.tools.length === 0 ? t("tools.mcpNoTools") : t("tools.mcpSelectTool"), { size: "md", color: "light" })); }
}
