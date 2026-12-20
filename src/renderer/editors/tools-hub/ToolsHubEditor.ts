import { EditorId } from "../../../shared/editor-ids";
import { EditorModel, type EditorStateBase } from "../base/EditorModel";
import { untranslated } from "../../../shared/i18n/t";
import { ToolsHubIcon } from "../../theme/icons";
import { TOOLS_HUB_PAGE_ID } from "./tools-hub-page-id";

export { TOOLS_HUB_PAGE_ID } from "./tools-hub-page-id";

/** Which content tab the hub shows. Persisted in editor state (survives restart). */
export type HubTab = "editors" | "search" | "tools" | "site-extensions";
export type HubTabInput = HubTab | "repositories";
const VALID_HUB_TABS: readonly HubTab[] = ["editors", "search", "tools", "site-extensions"];
export type SearchHubTab = "boards" | "tools" | "site-extensions";
const VALID_SEARCH_HUB_TABS: readonly SearchHubTab[] = ["boards", "tools", "site-extensions"];

function normalizeHubTab(value: unknown): HubTab | undefined {
    if (value === "repositories") return "search";
    if (value === "builtin" || value === "boards") return "editors";
    return VALID_HUB_TABS.includes(value as HubTab) ? value as HubTab : undefined;
}

function restoreSearchHubTab(value: unknown): SearchHubTab {
    return VALID_SEARCH_HUB_TABS.includes(value as SearchHubTab) ? value as SearchHubTab : "boards";
}

export function normalizeRepositoryWidth(value: unknown): number {
    return typeof value === "number" && Number.isFinite(value) ? Math.min(480, Math.max(180, value)) : 260;
}

export interface ToolsHubEditorState extends EditorStateBase {
    /** State-type discriminator. */
    tab: HubTab;
    /** Search sub-tab selection, retained when the main tab changes. */
    searchTab: SearchHubTab;
    selectedSourceKey: string | null;
    repositoryPanelWidth: number;
}

export const getDefaultToolsHubEditorState = (): ToolsHubEditorState => ({
    id: TOOLS_HUB_PAGE_ID,
    title: untranslated("Tools & Editors"),
    modified: false,
    editor: EditorId.toolsHubView,
    tab: "editors",
    searchTab: "boards",
    selectedSourceKey: null,
    repositoryPanelWidth: 260,
});

/**
 * Tools & Editors hub — a singleton full-page counterpart to the AppBar "Tools & Editors"
 * slide-out panel. Four content tabs (Editors / Tools / Site extensions / Search)
 * plus a Pinned rail. Like About/Storybook it is a page-sized
 * `hasContentHost: false` editor reached only via `showToolsHubPage`; the fixed page id makes
 * it a singleton (`addPage` dedupes).
 */
export class ToolsHubEditor extends EditorModel<ToolsHubEditorState> {
    /** Editor identity. Matches `EditorDescriptor.editorId`. */
    readonly editorId = EditorId.toolsHubView;

    noLanguage = true;
    skipSave = true;
    showBackgroundOrnament = true;

    getIconElement = (): SVGElement | undefined => ToolsHubIcon.createElement();

    setTab(tab: HubTabInput): void {
        const normalized = normalizeHubTab(tab);
        if (!normalized || ![...VALID_HUB_TABS, "repositories"].includes(tab)) {
            throw new Error(`Unknown Tools hub tab ${JSON.stringify(tab)}. Valid tabs: ${VALID_HUB_TABS.join(", ")}.`);
        }
        this.state.update((s) => {
            s.tab = normalized;
        });
    }

    setSearchTab(tab: SearchHubTab): void {
        if (!VALID_SEARCH_HUB_TABS.includes(tab)) {
            throw new Error(`Unknown Tools hub search tab ${JSON.stringify(tab)}. Valid tabs: ${VALID_SEARCH_HUB_TABS.join(", ")}.`);
        }
        this.state.update((s) => {
            s.searchTab = tab;
        });
    }

    /** Preserve the title across restore (parity with About). */
    async restore(): Promise<void> {
        await super.restore();
        this.state.update((s) => {
            s.tab = normalizeHubTab(s.tab) ?? "editors";
            s.selectedSourceKey = typeof s.selectedSourceKey === "string" && s.selectedSourceKey ? s.selectedSourceKey : null;
            s.repositoryPanelWidth = normalizeRepositoryWidth(s.repositoryPanelWidth);
            s.searchTab = restoreSearchHubTab(s.searchTab);
            s.title = untranslated("Tools & Editors");
        });
    }
}
