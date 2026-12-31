type AttributeValue = string | number | boolean | null | undefined;

/** What a button and an input hand over to their element as it is. */
interface NativeAttributes {
    onBlur?: (event: FocusEvent) => void;
    onClick?: (event: MouseEvent) => void;
    onContextMenu?: (event: MouseEvent) => void;
    onFocus?: (event: FocusEvent) => void;
    role?: string;
    tabIndex?: number;
    hidden?: boolean;
    autoFocus?: boolean;
    [name: `aria-${string}`]: AttributeValue;
    [name: `data-${string}`]: AttributeValue;
}

export interface NativeButtonAttributes extends NativeAttributes {
    type?: "button" | "submit" | "reset";
}

export interface NativeInputAttributes extends NativeAttributes {
    type?: string;
    value?: string | number;
    defaultValue?: string | number;
    checked?: boolean;
    disabled?: boolean;
    readOnly?: boolean;
    min?: number | string;
    max?: number | string;
    step?: number | string;
    placeholder?: string;
    autoComplete?: string;
}

/** Hands the attributes and listeners among the props of a view over to its element. */
export class NativeProps {
    private readonly applied = new Map<string, unknown>();
    private readonly listeners = new Set<string>();

    /** `own`: the props that the view handles itself. */
    public constructor(private readonly element: HTMLElement, private readonly own: Record<string, true>) {}

    /** Writes only what has changed: what a menu, a popover or the page has written to the element stays. */
    public apply(props: object): void {
        const next = new Map<string, unknown>(Object.entries(props).filter(([key]) => !(key in this.own)));
        for (const key of this.applied.keys()) {
            if (!next.has(key)) next.set(key, undefined);
        }
        for (const [key, value] of next) {
            if (this.applied.get(key) === value) continue;
            this.applied.set(key, value);
            if (key.startsWith("on")) this.listen(key);
            else this.setAttribute(key, value);
        }
    }

    /** The view is gone: nobody is called any more. */
    public clear(): void {
        this.applied.clear();
    }

    private listen(key: string): void {
        if (this.listeners.has(key)) return;
        this.listeners.add(key);
        this.element.addEventListener(key.slice(2).toLowerCase(), (event) => {
            const handler = this.applied.get(key);
            if (typeof handler === "function") handler(event);
        });
    }

    private setAttribute(name: string, value: unknown): void {
        // `aria-*` has the words "true" and "false"; any other attribute is there or not.
        if (value == null || (value === false && !name.startsWith("aria-"))) this.element.removeAttribute(name);
        else this.element.setAttribute(name, value === true && !name.startsWith("aria-") ? "" : String(value));
    }
}

/** A number is in pixels. */
export function cssLength(value: number | string | undefined): string {
    return typeof value === "number" ? `${value}px` : value ?? "";
}
