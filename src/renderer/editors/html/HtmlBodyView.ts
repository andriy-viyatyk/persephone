import { t } from "../../../shared/i18n/t";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { reportFramePress } from "../../uikit/shared/frame-press";
import type { HtmlEditor } from "./HtmlEditor";
import { api } from "../../../ipc/renderer/api";
import { errMessage } from "../../../shared/utils";
import { createTextElement } from "../../uikit/Text/text-style";
import { mayLoadDirectly } from "../../api/pages/page-source-session";

// Injected into the previewed HTML. The nested browser document owns both listeners
// until navigation replaces that document; they are not host view/model resources.
// Two capture-phase listeners:
//  1. Block <a> navigation out of the previewed document. A link to a `#` address of the same
//     document works: prototypes switch their pages with it.
//  2. On any pointerdown, ping the host (`html:interact`) so it can dismiss open
//     menus / popovers. Its click events don't bubble to the host document.
const injectedScript = `<script>document.addEventListener("click",function(e){var path=e.composedPath?e.composedPath():[e.target],a=null;for(var i=0;i<path.length;i++){if(path[i]&&path[i].localName==="a"){a=path[i];break;}}if(!a)return;var href=a.href;if(typeof href!=="string")href=href&&href.baseVal;if(!href)return;var to=new URL(href,document.baseURI),from=new URL(location.href);to.hash="";from.hash="";if(href.indexOf("#")!==-1&&to.href===from.href)return;e.preventDefault();},true);document.addEventListener("pointerdown",function(){try{window.parent.postMessage({__persephone:"html:interact"},"*");}catch(e){}},true);</script>`;

// Injected ahead of the previewed document's own scripts, so it must go at the very top.
//
// The preview iframe has a real `html-preview://` origin, isolated from the host document. When
// the preview was a `srcdoc` document (before ), rewriting its `about:srcdoc` history URL
// was refused, and how Chromium refused depended on the host document's scheme: served over http
// (the dev server)
// it throws a catchable `SecurityError` and the page carries on, but under `file://` (a packaged
// build) it tears the frame down instead, leaving the preview a blank grey rectangle. Mockups
// that keep their tab in the URL (`history.replaceState(null, "", "#tab")`) therefore rendered in
// dev and showed nothing in the installed app.
//
// A no-op is the whole fix for opaque-origin documents: the preview has no address bar and no
// session history of its own, so there is nothing for a history rewrite to mean here. The guard
// keeps it inert for the real `html-preview://` origin and applies only when `self.origin` is null.
const injectedPrologue = `<script>(function(){if(self.origin!=="null")return;var noop=function(){};try{history.replaceState=noop;history.pushState=noop;}catch(e){}})();</script>`;

// A leading `<!doctype html>` has to stay first — anything ahead of it drops the preview into
// quirks mode.
const doctypePattern = /^\s*<!doctype[^>]*>/i;

function withInjectedScripts(content: string): string {
    const doctype = doctypePattern.exec(content);
    const at = doctype ? doctype[0].length : 0;
    return content.slice(0, at) + injectedPrologue + content.slice(at) + injectedScript;
}

export interface HtmlBodyViewProps {
    model: HtmlEditor;

}

export class HtmlBodyView extends VanillaView<HtmlBodyViewProps> {
    private readonly iframe: HTMLIFrameElement;
    /** Shown instead of the preview on a routed page. */
    private readonly notice = createTextElement(t("editors.notShownRouted"), { size: "md", color: "light" });
    private model: HtmlEditor;
    private hostContentSubscription: (() => void) | undefined;
    private hostPipeSubscription: (() => void) | undefined;
    private boundModel: HtmlEditor | undefined;
    private boundHost: HtmlEditor["host"] = null;
    private queueSubscription: (() => void) | undefined;
    private detachViewPort: (() => void) | undefined;
    private readonly previewId = crypto.randomUUID();
    private revision = 0;
    private appliedContent: string | undefined;
    private appliedResourceRoot: string | undefined;

    public constructor(props: HtmlBodyViewProps) {
        const iframe = document.createElement("iframe");
        iframe.setAttribute("sandbox", "allow-scripts allow-same-origin");
        iframe.title = t("editors.htmlPreview");
        const root = document.createElement("div");
        root.style.display = "flex";
        root.style.flexDirection = "column";
        root.style.flex = "1";
        root.style.minHeight = "0";
        super(props, root);
        this.iframe = iframe;
        this.notice.style.padding = "16px";
        this.notice.hidden = true;
        this.root.append(this.notice, iframe);
        this.model = props.model;
    }

    protected onMount(): void {
        this.applyContent(this.model.host?.state.get().content ?? "", this.model.resourceRoot());
        this.applyFrameStyle();
        this.attachModelViewPort();
        this.own(() => this.detachViewPort?.());
        this.bindToHostIfNeeded();
        this.installMessageListener();
        this.queueSubscription = this.ownSubscription(this.model.queue.subscribe(() => {
            // Deliberate no-op: drain the focus queue to keep its lifecycle clean.
        }));
    }

    protected onUpdate(props: HtmlBodyViewProps): void {

        const modelChanged = this.model !== props.model;
        if (modelChanged) {
            this.detachViewPort?.();
            this.queueSubscription?.();
            this.queueSubscription = undefined;
            this.model = props.model;
            this.attachModelViewPort();
            this.queueSubscription = this.ownSubscription(this.model.queue.subscribe(() => {
                // Deliberate no-op: drain the focus queue to keep its lifecycle clean.
            }));
        }

        this.bindToHostIfNeeded();
        this.applyContent(this.model.host?.state.get().content ?? "", this.model.resourceRoot());
    }

    protected onDispose(): void {
        this.detachViewPort?.();
        void api.clearHtmlPreview(this.previewId);
    }

    private attachModelViewPort(): void {
        this.detachViewPort = this.model.attachViewPort({
            captureRect: () => this.iframe.getBoundingClientRect(),
        });
    }

    private applyContent(content: string, resourceRoot = this.model.resourceRoot()): void {
        // The preview document loads its own resources over the direct connection. Asked on every apply, so a
        // later mark counts.
        const shown = mayLoadDirectly(this.model.page);
        this.notice.hidden = shown;
        this.iframe.style.display = shown ? "" : "none";
        if (!shown) {
            this.appliedContent = undefined;
            this.revision++;
            this.iframe.removeAttribute("src");
            return;
        }
        // Assigning the preview URL navigates the nested document — it reloads the
        // preview and re-runs its scripts. The previous view wrote the attribute only when
        // the value actually changed, and `onUpdate` fires on every shell re-render, so an
        // unguarded write would reload the preview (losing
        // scroll position) on updates that did not touch the content.
        const next = withInjectedScripts(content);
        if (next === this.appliedContent && resourceRoot === this.appliedResourceRoot) return;
        this.appliedContent = next;
        this.appliedResourceRoot = resourceRoot;
        const revision = ++this.revision;
        void api.setHtmlPreview(this.previewId, next, resourceRoot).then(() => {
            // A newer edit may have been sent while this one was in flight; only the latest loads.
            if (revision === this.revision && !this.isDisposed) {
                this.iframe.src = `html-preview://${this.previewId}/?r=${revision}`;
            }
        }, (error: unknown) => console.warn(`HTML preview update failed: ${errMessage(error)}`));
    }

    private applyFrameStyle(): void {
        this.iframe.style.border = "none";
        this.iframe.style.flex = "1";
    }

    private bindToHostIfNeeded(): void {
        const host = this.model.host;
        if (this.model === this.boundModel && host === this.boundHost
            && this.hostContentSubscription && this.hostPipeSubscription) return;

        this.hostContentSubscription?.();
        this.hostContentSubscription = undefined;
        this.hostPipeSubscription?.();
        this.hostPipeSubscription = undefined;
        this.boundModel = this.model;
        this.boundHost = host;
        if (!host) return;

        this.hostContentSubscription = this.ownSubscription(host.state.subscribe(
            (content: string) => this.applyContent(content, this.model.resourceRoot()),
            (state) => state.content,
        ));
        this.hostPipeSubscription = this.ownSubscription(host.pipeState.subscribe(() => {
            this.applyContent(host.state.get().content, this.model.resourceRoot());
        }));
    }

    private installMessageListener(): void {
        const onMessage = (event: MessageEvent): void => {
            if (event.source !== this.iframe.contentWindow) return;
            const data = event.data as { __persephone?: string } | undefined;
            if (data?.__persephone === "html:interact") reportFramePress(this.iframe);
        };

        window.addEventListener("message", onMessage);
        this.ownSubscription(() => window.removeEventListener("message", onMessage));
    }
}
