import { pages } from "../../api/pages";
import { isPrimaryModifier, primaryModifier } from "../../../shared/keymap";
import { isShortcutKey, letterShortcuts } from "../../../shared/shortcut-keys";
import type { ImageAnnotationModel } from "./ImageAnnotationModel";

export class ImageAnnotationInteraction {
    private readonly disposers: Array<() => void> = [];
    private live = true;

    constructor(private readonly root: HTMLElement, private readonly viewport: HTMLElement, private readonly model: ImageAnnotationModel, private readonly pageId: () => string | undefined) {
        const onKeyDown = (event: KeyboardEvent): void => {
            const primary = isPrimaryModifier(event);
            if (primary) model.setHeld(true);
            else model.setHeld(event.ctrlKey || event.metaKey);
            if (primary && !event.altKey && isShortcutKey(event, letterShortcuts.undo) && model.drawingMode) {
                event.preventDefault();
                event.stopPropagation();
                model.undo();
            }
        };
        const onKeyUp = (event: KeyboardEvent): void => {
            if ((primaryModifier === "Ctrl" && event.key === "Control") || (primaryModifier === "Cmd" && event.key === "Meta")) { model.setHeld(false); model.cancelDraft(); }
            else if (event.ctrlKey || event.metaKey) model.setHeld(true);
            else model.setHeld(false);
        };
        const onBlur = (): void => { model.setHeld(false); model.cancelDraft(); };
        const onFocusOut = (event: FocusEvent): void => {
            if (event.relatedTarget instanceof Node && root.contains(event.relatedTarget)) return;
            model.setHeld(false); model.cancelDraft();
        };
        root.addEventListener("keydown", onKeyDown);
        root.addEventListener("keyup", onKeyUp);
        root.addEventListener("focusout", onFocusOut);
        window.addEventListener("blur", onBlur);
        this.disposers.push(() => root.removeEventListener("keydown", onKeyDown));
        this.disposers.push(() => root.removeEventListener("keyup", onKeyUp));
        this.disposers.push(() => root.removeEventListener("focusout", onFocusOut));
        this.disposers.push(() => window.removeEventListener("blur", onBlur));
        this.disposers.push(pages.state.subscribe(() => {
            const active = pages.query.activePage?.id === this.pageId();
            model.setActive(active);
            if (!active) { model.setHeld(false); model.cancelDraft(); }
            else this.focusWhenActive();
        }, (state) => state.ordered.at(-1)?.id));
        model.setActive(pages.query.activePage?.id === this.pageId());
        this.focusWhenActive();
    }

    dispose(): void { this.live = false; for (const dispose of this.disposers.splice(0)) dispose(); }

    private focusWhenActive(): void {
        const id = this.pageId();
        if (!id || pages.query.activePage?.id !== id) return;
        queueMicrotask(() => {
            if (!this.live || pages.query.activePage?.id !== id || this.root.contains(document.activeElement)) return;
            this.viewport.focus();
        });
    }
}
