/** A hub tab owns its actions; the hub only places their roots. */
export interface ToolsHubToolbarBody {
    setFilter(text: string): void;
    toolbarActions?(): HTMLElement[];
}
