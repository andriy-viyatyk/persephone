import { pages } from "../../api/pages";
import type { IPageHost } from "../../api/pages/IPageHost";
import { ui } from "../../api/ui";
import type { IAiElementDeclaration, IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import { createElements } from "ai-vision/dom";
import { pageScopeSelector } from "./page-elements";
import { tabIsActive, tabSoundInputs } from "../../api/pages/page-tab-state";

const TAB_ELEMENTS: readonly IAiElementDeclaration[] = [
    { name: "page-tab", purpose: "This page's tab.", where: "in the header tab strip" },
    { name: "tab-language", purpose: "This page's language/editor-type button, when the editor has one.", where: "inside this page's tab" },
    { name: "tab-close", purpose: "Close or ungroup button.", where: "right edge of this page's tab" },
    { name: "tab-sound", purpose: "Mute/unmute button, while the sound indicator is shown.", where: "inside this page's tab" },
];

const TAB_MEMBERS: readonly IAiMember[] = [
    { name: "title", kind: "property", summary: "The page title, even when a pinned tab hides it." },
    { name: "modified", kind: "property", summary: "Unsaved changes." },
    { name: "pinned", kind: "property", summary: "Pinned on the left; a right-pinned tab is false." },
    { name: "pinSide", kind: "property", summary: "\"left\", \"right\" or undefined." },
    { name: "active", kind: "property", summary: "Shown as active, including the grouped partner beside the active page." },
    { name: "soundIndicator", kind: "property", summary: "Whether the sound/mute indicator is shown." },
];

function centerTabElement(selector: string): void {
    const element = document.querySelector<HTMLElement>(selector);
    element?.scrollIntoView({ block: "nearest", inline: "center" });
}

export class PageTabNode implements IAiVisible {
    constructor(
        private readonly hostProvider: () => IPageHost | null,
        /** True when the caller may not read this page's title (see PageWrapper). */
        private readonly titleHidden: () => boolean = () => false,
    ) {}

    private get page() {
        const host = this.hostProvider();
        return host ? pages.query.findPage(host.id) : undefined;
    }

    get title(): string {
        if (this.titleHidden()) return "Private page";
        return this.page?.title ?? "";
    }

    get modified(): boolean {
        return this.page?.modified ?? false;
    }

    get pinned(): boolean {
        return this.page?.pinned ?? false;
    }

    get pinSide(): "left" | "right" | undefined {
        return this.page?.pinSide;
    }

    get active(): boolean {
        const page = this.page;
        if (!page) return false;
        return tabIsActive(pages.state.get(), page.id);
    }

    get soundIndicator(): boolean {
        const editor = this.page?.mainEditor;
        const sound = tabSoundInputs(editor, editor?.state.get() as { _anyTabAudible?: boolean; pageMuted?: boolean } | undefined);
        return Boolean(sound.anyTabAudible || sound.pageMuted || sound.soundButtonWhenSilent);
    }

    get aiVision(): IAiVisionDescriptor {
        const host = this.hostProvider();
        const elements = createElements(TAB_ELEMENTS, ui.highlightElement.bind(ui), {
            scopeSelector: host ? pageScopeSelector(host.id) : undefined,
            scopeRootNames: ["page-tab"],
            beforeHighlight: centerTabElement,
            highlightOptions: { scroll: false },
        });
        return {
            kind: "PageTab",
            summary: "This page's tab: its state and controls.",
            members: [...TAB_MEMBERS, ...elements.members],
            provide: elements.provide,
            elements: TAB_ELEMENTS,
            help: "Reading or highlighting this node never activates the page. Tab actions are on pages: showPage, closePage, pinTab, unpinTab, moveTab.",
            summarize: () => ({
                kind: "PageTab",
                title: this.title,
                modified: this.modified,
                pinned: this.pinned,
                pinSide: this.pinSide,
                active: this.active,
                soundIndicator: this.soundIndicator,
            }),
        };
    }
}
