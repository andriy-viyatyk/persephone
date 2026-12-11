import { TComponentState } from "../../core/state/state";
import { originLabel } from "../../../shared/origin-label";
import type { BrowserEditor } from "./BrowserEditor";

/** How long the notice stays up after a page enters fullscreen or locks the pointer (Chrome's
 *  exit bubble is up for a similar few seconds). */
const EXCLUSIVE_ACCESS_NOTICE_MS = 4000;

export type ExclusiveAccessKind = "fullscreen" | "pointer-lock";

export interface ExclusiveAccessNotice {
    kind: ExclusiveAccessKind;
    /** `originLabel(tab.url)` when the notice was raised; "" when the page has none. */
    origin: string;
    /** Monotonic token: a repeated `show` of the same kind must re-fire the view. */
    revision: number;
}

interface BrowserExclusiveAccessState {
    byTab: Record<string, ExclusiveAccessNotice>;
}

/** Which exclusive-access notice each tab shows: one slot per tab, auto-hidden after a few seconds. */
export class BrowserExclusiveAccessModel {
    readonly state = new TComponentState<BrowserExclusiveAccessState>({ byTab: {} });
    private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
    private revision = 0;

    constructor(private readonly model: BrowserEditor) {
        model.tabReleased.subscribe((tabId) => this.hide(tabId));
    }

    show = (tabId: string, kind: ExclusiveAccessKind): void => {
        const tab = this.model.findTab(tabId);
        if (!tab) return;
        const notice: ExclusiveAccessNotice = { kind, origin: originLabel(tab.url), revision: ++this.revision };
        this.state.update((state) => { state.byTab[tabId] = notice; });
        clearTimeout(this.timers.get(tabId));
        this.timers.set(tabId, setTimeout(() => this.hide(tabId), EXCLUSIVE_ACCESS_NOTICE_MS));
    };

    /** Hide the tab's notice; with `kind`, only when it is the one showing. */
    hide = (tabId: string, kind?: ExclusiveAccessKind): void => {
        const current = this.state.get().byTab[tabId];
        if (!current || (kind && current.kind !== kind)) return;
        clearTimeout(this.timers.get(tabId));
        this.timers.delete(tabId);
        this.state.update((state) => { delete state.byTab[tabId]; });
    };
}
