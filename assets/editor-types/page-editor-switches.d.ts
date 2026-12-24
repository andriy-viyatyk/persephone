export interface IEditorSwitchOption {
    readonly id: string;
    readonly label: string;
    readonly title?: string;
}

export interface IPageEditorSwitches {
    readonly current: string;
    readonly options: readonly IEditorSwitchOption[];
    /** A page with content from a Tor or proxied page refuses a board that the user installed with `routed-page`; the user switches it in the toolbar. */
    switchTo(id: string): Promise<void>;
    readonly elements: readonly {
        readonly name: string;
        readonly purpose: string;
        readonly selector: string;
        readonly visible: boolean;
    }[];
}
