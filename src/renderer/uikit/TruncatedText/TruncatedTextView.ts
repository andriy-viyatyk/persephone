import { setTooltip } from "@persephone-ui/core";
import { fillSlot, type SlotContent } from "../shared/fill-slot";
import {
    applyRestProps,
    clearRestListeners,
    createRestPropsState,
    type NativeHTMLAttributes,
    type RestPropsState,
    splitProps,
    type CompleteKeys,
} from "../shared/dom-props";
import { VanillaView } from "../shared/vanilla-view";
import "./TruncatedText.css";

export interface TruncatedTextOwnProps {
    /** Optional debug label emitted as `data-name` on the root element. Use to disambiguate
     *  multiple instances in DOM inspector output. Never used for styling. */
    name?: string;
    children?: SlotContent;
}



export interface TruncatedTextProps
    extends Omit<NativeHTMLAttributes<HTMLSpanElement>, "style" | "className" | "children"> , TruncatedTextOwnProps{
}

export type TruncatedTextViewProps = TruncatedTextProps;

function getTextFromSlotContent(children: SlotContent): string {
    if (children instanceof Node) return children.textContent ?? "";
    if (typeof children === "string" || typeof children === "number") return String(children);
    if (Array.isArray(children)) return children.map(getTextFromSlotContent).join("");
    return "";
}

const TRUNCATEDTEXT_OWN_KEYS = ["name", "children"] as const satisfies readonly (keyof TruncatedTextOwnProps)[];
const checkedOwnKeys: CompleteKeys<TruncatedTextOwnProps, typeof TRUNCATEDTEXT_OWN_KEYS> = TRUNCATEDTEXT_OWN_KEYS;
const TRUNCATEDTEXT_LEGACY_KEYS = [] as const satisfies readonly (keyof TruncatedTextProps)[];



export class TruncatedTextView extends VanillaView<TruncatedTextViewProps> {
    private readonly restPropsState: RestPropsState = createRestPropsState();
    private contentCleanup: (() => void) | undefined;
    private text = "";

    public constructor(props: TruncatedTextViewProps) {
        super(props, document.createElement("span"));
    }

    protected onMount(): void {
        this.applyConstructionRestProps(this.props);
        this.applyProps(this.props);
        this.updateContent(this.props.children);
        setTooltip(this.root, () => this.root.scrollWidth > this.root.offsetWidth && this.text ? this.text : undefined);
        this.own(() => this.clearContent());
        this.own(() => clearRestListeners(this.root, this.restPropsState));
    }

    protected onUpdate(props: TruncatedTextViewProps): void {
        this.applyProps(props);
        this.updateContent(props.children);
    }

    private applyProps(props: TruncatedTextViewProps): void {
        const { name, children: _children, ..._rest } = props;
        this.root.dataset.type = "truncated-text";
        if (name === undefined) delete this.root.dataset.name;
        else this.root.dataset.name = name;
    }

    private applyConstructionRestProps(props: TruncatedTextViewProps): void {
        const rest = splitProps(props, [...checkedOwnKeys, ...TRUNCATEDTEXT_LEGACY_KEYS] as const);
        applyRestProps(this.root, rest as Record<string, unknown>, this.restPropsState);
    }

    /**
     * `fillSlot` owns the transition between content arms — it must not be
     * pre-cleared, or the cached slot state is discarded and the
     * next call builds a second root on the same element.
     */
    private updateContent(children: SlotContent): void {
        this.contentCleanup = fillSlot(this.root, children);
        this.text = getTextFromSlotContent(children);
    }

    private clearContent(): void {
        this.contentCleanup?.();
        this.contentCleanup = undefined;
    }
}
