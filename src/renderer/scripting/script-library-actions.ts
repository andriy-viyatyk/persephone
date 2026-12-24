import { libraryService, type ScriptPanelEntry } from "../api/library-service";
import type { ScriptPanelState } from "../editors/base/script-panel/ScriptPanel";
import type { IListBoxItem } from "../uikit/ListBox/types";

export interface ScriptDropdownEntry extends IListBoxItem {
    value: string;
    label: string;
    entry: ScriptPanelEntry | null;
}

export function getAvailableScripts(language: string): ScriptDropdownEntry[] {
    libraryService.ensureInitialized();
    const index = libraryService.scriptPanelIndex;
    const entries: ScriptDropdownEntry[] = [];
    for (const entry of index[language] || []) {
        entries.push({ value: entry.path, label: entry.name, entry });
    }
    for (const entry of index.all || []) {
        entries.push({ value: entry.path, label: "all/" + entry.name, entry });
    }
    return entries;
}

export function getSelectedDropdownEntry(
    state: Pick<ScriptPanelState, "selectedScript">,
    entries: ScriptDropdownEntry[],
): ScriptDropdownEntry | null {
    if (!state.selectedScript) return null;
    return entries.find((entry) => entry.entry?.path === state.selectedScript) ?? null;
}
