import { t } from "../../../shared/i18n/t";
import { createLinkData } from "../../../shared/link-data";
import { PERSEPHONE_GUIDE_PREFIX } from "../../../shared/guides/guide-links";
import { app } from "../../api/app";
import { toClipboard } from "../../api/clipboard";
import { ContextMenuEvent } from "../../api/events/events";
import type { SourceSession } from "../../api/pages/page-source-session";
import { guard } from "../../core/utils/guard";
import { CopyIcon, OpenFileIcon } from "../../theme/icons";
import { MarkdownViewer, type MarkdownBlock, type MarkdownViewerProps, type ResolveUrl } from "../../controls/kit-markdown";
import { nameElement } from "../../view/name-element";
import { appendLinkOpenMenuItems } from "../shared/link-open-menu";
import { detectGitRoot } from "./detect-git-root";
import { blockButtonsOf, containersToFences, copyBlock, diagramBlocks, highlightByMonaco } from "./markdown-blocks";
import { canRenderDiagrams, createUrlResolver, markdownOriginForPath, type MarkdownOrigin, type MarkdownPlace } from "./markdown-links";
import "./MarkdownView.css";

export interface MarkdownSource {
    text: string;
    compact?: boolean;
    /** Where the text is from: relative links and images are found from there. */
    filePath?: string;
    /** Absent: derived from `filePath`; no path is untrusted. */
    origin?: MarkdownOrigin;
    /** Record of the page the text is on; what is opened from the text carries it. */
    sourceSession?: SourceSession;
    /** The user has clicked on a link. With `true` it is done, else it opens in a new tab. */
    onLink?: (href: string, event: MouseEvent) => boolean;
}

/** The kit's Markdown viewer with Persephone's links, images, diagrams and "Open in …" buttons. */
export class MarkdownView extends MarkdownViewer {
    private place: MarkdownPlace | undefined;
    private resolver: ResolveUrl | undefined;
    private wikiRoot: string | undefined;
    private isEnded = false;

    public constructor(private source: MarkdownSource) {
        super();
        nameElement(this, "markdown");
        this.show(source);
    }

    /** Shows another text, or the same one in another way. */
    public show(source: MarkdownSource): void {
        const isMoved = source.filePath !== this.source.filePath;
        this.source = source;
        if (isMoved) this.findWikiRoot();
        this.update(this.optionsFor(source));
    }

    public get detailsCount(): number {
        return this.root.querySelectorAll("details").length;
    }

    public setDetailsOpen(open: boolean): void {
        for (const details of this.root.querySelectorAll("details")) details.open = open;
    }

    public override scrollToAnchor(name: string): boolean {
        return super.scrollToAnchor(name) || this.scrollToOldAnchor(name);
    }

    protected override onMount(): void {
        super.onMount();
        this.listen(this.root, "contextmenu", (event) => this.showLinkMenu(event));
        this.own(() => { this.isEnded = true; });
        this.findWikiRoot();
    }

    private optionsFor(source: MarkdownSource): MarkdownViewerProps {
        const { text, compact, filePath } = source;
        const origin = source.origin ?? markdownOriginForPath(filePath);
        return {
            text: containersToFences(text),
            compact,
            resolveUrl: this.resolverFor({ filePath, wikiRoot: this.wikiRoot, origin }),
            blocks: canRenderDiagrams(origin) ? diagramBlocks : undefined,
            highlight: highlightByMonaco,
            blockButtons: this.buttonsOf,
            onCopy: copyBlock,
            onLink: this.followLink,
        };
    }

    /** The viewer reads the whole text again for another resolver, so it gets one only when it finds something else. */
    private resolverFor(place: MarkdownPlace): ResolveUrl {
        const { place: old } = this;
        if (!this.resolver || old?.filePath !== place.filePath || old?.wikiRoot !== place.wikiRoot || old?.origin !== place.origin) {
            this.place = place;
            this.resolver = createUrlResolver(place);
        }
        return this.resolver;
    }

    private findWikiRoot(): void {
        this.wikiRoot = undefined;
        const { filePath } = this.source;
        const address = filePath?.toLowerCase();
        if (!filePath || !address || address.startsWith("mneme://") || address.startsWith(PERSEPHONE_GUIDE_PREFIX)) return;
        void guard("Failed to detect git root", async () => {
            const root = await detectGitRoot(filePath);
            if (this.isEnded || !root || this.source.filePath !== filePath) return;
            this.wikiRoot = root;
            this.update(this.optionsFor(this.source));
        });
    }

    private readonly buttonsOf = (block: MarkdownBlock) => blockButtonsOf(block, this.openLink);

    private readonly followLink = (href: string, event: MouseEvent): void => {
        // The viewer has looked for this place already, and there is none.
        if (href.startsWith("#") || this.source.onLink?.(href, event)) return;
        void guard(t("api.failedToOpenUrl"), () => this.openLink(href));
    };

    private readonly openLink = async (href: string): Promise<void> => {
        await app.events.openRawLink.sendAsync(
            createLinkData(href, { sourceId: "markdown-link", sourceSession: this.source.sourceSession }),
        );
    };

    private showLinkMenu(event: MouseEvent): void {
        const href = event.target instanceof Element ? event.target.closest("a")?.getAttribute("href") : undefined;
        if (!href) return;
        const { items } = ContextMenuEvent.fromNativeEvent(event, "markdown-link");
        const isExternal = /^https?:\/\//.test(href);
        if (!isExternal && !href.startsWith("#")) {
            items.push({
                id: "open-in-new-tab",
                startGroup: true,
                label: t("editors.openInNewTab"),
                icon: OpenFileIcon.createElement(),
                onClick: () => this.openLink(href),
            });
        }
        items.push({
            id: "copy-link",
            label: t("editors.copyLink"),
            icon: CopyIcon.createElement(),
            onClick: () => { toClipboard(href); },
        });
        if (isExternal) appendLinkOpenMenuItems(items, href);
    }

    /**
     * Finds a heading by a link that was written when names had only Latin letters: `#rsum` for "Résumé", `#2` for "Крок 2".
     * As now, the second heading with the same name was `#rsum-1`.
     */
    private scrollToOldAnchor(name: string): boolean {
        const wanted = name.toLowerCase().replace(/^[#-]+|-+$/g, "");
        if (!wanted) return false;
        const used = new Map<string, number>();
        for (const heading of this.root.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")) {
            const slug = oldSlug(heading.textContent);
            const count = used.get(slug) ?? 0;
            used.set(slug, count + 1);
            if ((count ? `${slug}-${count}` : slug) === wanted) return super.scrollToAnchor(heading.dataset.anchor ?? "");
        }
        return false;
    }
}

function oldSlug(text: string): string {
    return text.trim().toLowerCase().replace(/[^\w\s-]/g, "").replace(/[\s-]+/g, "-").replace(/^-+|-+$/g, "");
}
