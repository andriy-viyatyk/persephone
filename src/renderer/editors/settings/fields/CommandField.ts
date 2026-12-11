import { InputView } from "../../../uikit/Input/InputView";
import type { InputProps } from "../../../uikit/Input/InputView";
import { VanillaView } from "../../../uikit/shared/vanilla-view";
import type { SettingsStore } from "./settings-store";
import "../../../uikit/Input/Input.css";

export interface CommandFieldProps {
    store: SettingsStore<string>;
    id: string;
    ariaLabel: string;
    placeholder: string;
    name?: string;
    width?: number | string;
    onError?: (operation: "read" | "write", error: unknown) => void;
}

/** A store-bound command text field: the draft is committed on blur or Enter. */
export class CommandField extends VanillaView<CommandFieldProps> {
    private input: InputView | undefined;
    private draft = "";
    private readGeneration = 0;

    public constructor(props: CommandFieldProps) {
        const input = new InputView({ type: "text", size: "sm", value: "", onChange: () => {} });
        super(props, input.root);
        this.input = this.child(input);
    }

    protected onMount(): void {
        this.input?.update(this.inputProps());
        this.input?.mount();
        this.own(this.props.store.subscribe(this.props.id, (value) => this.applyValue(value)));
        void this.loadValue();
    }

    protected onDispose(): void {
        this.input = undefined;
    }

    private inputProps(): InputProps {
        return {
            name: this.props.name,
            type: "text",
            size: "sm",
            width: this.props.width,
            "aria-label": this.props.ariaLabel,
            placeholder: this.props.placeholder,
            value: this.draft,
            onChange: (value) => { this.draft = value; },
            onBlur: () => { void this.commit(); },
            onKeyDown: (event) => {
                if (event.key === "Enter") this.input?.inputElement?.blur();
            },
        };
    }

    private applyValue(value: string): void {
        this.draft = value;
        this.input?.update(this.inputProps());
    }

    private async loadValue(): Promise<void> {
        const generation = ++this.readGeneration;
        try {
            const result = this.props.store.get(this.props.id);
            const value = result instanceof Promise ? await result : result;
            if (!this.isDisposed && generation === this.readGeneration) this.applyValue(value);
        } catch (error: unknown) {
            if (this.isDisposed || generation !== this.readGeneration) return;
            this.applyValue("");
            this.props.onError?.("read", error);
        }
    }

    private async commit(): Promise<void> {
        const value = this.draft;
        try {
            await this.props.store.set(this.props.id, value);
        } catch (error: unknown) {
            if (this.isDisposed) return;
            this.props.onError?.("write", error);
            await this.loadValue();
        }
    }
}
