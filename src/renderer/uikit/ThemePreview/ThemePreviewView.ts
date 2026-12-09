import "./ThemePreview.css";
import { VanillaView } from "../shared/vanilla-view";

export interface ThemePreviewProps {
    /** Optional debug label emitted as `data-name` on the root element. */
    name?: string;
    size?: "sm" | "md";
    bgDefault: string;
    bgDark: string;
    textDefault: string;
    accentColor: string;
}

/** Miniature window drawn from four theme colors. */
export class ThemePreviewView extends VanillaView<ThemePreviewProps> {
    private header: HTMLDivElement | undefined;
    private body: HTMLDivElement | undefined;
    private accentLine: HTMLDivElement | undefined;
    private textLine: HTMLDivElement | undefined;
    private shortLine: HTMLDivElement | undefined;

    public constructor(props: ThemePreviewProps) {
        const root = document.createElement("div");
        root.dataset.type = "theme-preview";
        super(props, root);
    }

    protected onMount(): void {
        this.header = document.createElement("div");
        this.header.dataset.part = "header";
        this.body = document.createElement("div");
        this.body.dataset.part = "body";
        this.accentLine = this.createLine("line-accent");
        this.textLine = this.createLine("line-long");
        this.shortLine = this.createLine("line-short");
        this.body.append(this.accentLine, this.textLine, this.shortLine);
        this.root.append(this.header, this.body);
        this.applyProps(this.props);
    }

    protected onUpdate(props: ThemePreviewProps): void {
        this.applyProps(props);
    }

    protected onDispose(): void {
        this.header = undefined;
        this.body = undefined;
        this.accentLine = undefined;
        this.textLine = undefined;
        this.shortLine = undefined;
    }

    private createLine(kind: string): HTMLDivElement {
        const line = document.createElement("div");
        line.dataset.part = "line";
        line.dataset.kind = kind;
        return line;
    }

    private applyProps(props: ThemePreviewProps): void {
        if (props.name === undefined) delete this.root.dataset.name;
        else this.root.dataset.name = props.name;
        this.root.dataset.size = props.size ?? "md";
        if (this.header) this.header.style.backgroundColor = props.bgDark;
        if (this.body) this.body.style.backgroundColor = props.bgDefault;
        if (this.accentLine) this.accentLine.style.backgroundColor = props.accentColor;
        if (this.textLine) this.textLine.style.backgroundColor = props.textDefault;
        if (this.shortLine) this.shortLine.style.backgroundColor = props.textDefault;
    }
}
