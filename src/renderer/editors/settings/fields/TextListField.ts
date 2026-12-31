import { Textarea } from "@persephone-ui/core";
import { nameElement } from "../../../uikit/shared/name-element";
import { VanillaView } from "../../../uikit/shared/vanilla-view";
import type { SettingsStore } from "./settings-store";

export interface TextListFieldProps {
    store: SettingsStore<string[]>;
    id: string;
    ariaLabel: string;
}

export class TextListField extends VanillaView<TextListFieldProps> {
    private readonly textarea: Textarea;
    private draft: string;
    private readGeneration = 0;

    public constructor(props: TextListFieldProps) {
        const textarea = nameElement(new Textarea({ label: props.ariaLabel, singleLine: true, maxRows: 10, size: "small" }), "textarea");
        super(props, textarea.root);
        this.textarea = this.child(textarea);
        this.draft = "";
    }

    protected onMount(): void {
        this.textarea.update({ onChange: (value) => { this.draft = value; } });
        this.textarea.mount();
        this.listen(this.textarea.root, "blur", () => { void this.commit(); });
        this.own(this.props.store.subscribe(this.props.id, (value) => this.applyValue(value)));
        void this.loadValue();
    }

    private applyValue(value: string[]): void {
        this.draft = value.join(", ");
        this.textarea.update({ value: this.draft });
    }

    private async loadValue(): Promise<void> {
        const generation = ++this.readGeneration;
        const result = this.props.store.get(this.props.id);
        if (result instanceof Promise) {
            const value = await result;
            if (!this.isDisposed && generation === this.readGeneration) this.applyValue(value);
        } else {
            this.applyValue(result);
        }
    }

    private async commit(): Promise<void> {
        const value = this.draft.split(",").map((item) => item.trim()).filter(Boolean);
        await this.props.store.set(this.props.id, value);
    }
}
