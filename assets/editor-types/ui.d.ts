/**
 * Handle for a progress overlay with updatable label.
 * Created by `app.ui.createProgress()`.
 */
export interface IProgressHandle {
    /** Update the progress overlay label. Setting updates the displayed progress overlay in real time. */
    label: string;
    /**
     * Show the overlay while promise is pending. Auto-closes on resolve/reject.
     * Returns the same promise (pass-through).
     */
    show<T>(promise: Promise<T>): Promise<T>;
}

/**
 * Options for the confirmation dialog.
 *
 * @example
 * await app.ui.confirm("Delete this file?", { title: "Confirm Delete", buttons: ["Delete", "Keep"] });
 */
export interface IConfirmOptions {
    /** Dialog title. Defaults to "Confirmation". */
    title?: string;
    /** Button labels. Defaults to ["Yes", "Cancel"]. */
    buttons?: string[];
    /**
     * Button that has keyboard focus when the dialog opens. Defaults to "Cancel", then "No", or the only button;
     * with other labels no button has focus. Name a confirming button only when what it does can be undone.
     */
    defaultButton?: string;
}

/**
 * Options for the input dialog.
 *
 * @example
 * const result = await app.ui.input("Enter file name:", { value: "untitled.txt", selectAll: true });
 */
export interface IInputOptions {
    /** Dialog title. Defaults to "Input". */
    title?: string;
    /** Initial input value. Defaults to "". */
    value?: string;
    /** Button labels. Defaults to ["OK", "Cancel"]. */
    buttons?: string[];
    /** Select all text on open. Defaults to false. */
    selectAll?: boolean;
}

/**
 * Result returned by the input dialog on confirm.
 */
export interface IInputResult {
    /** The value entered by the user. */
    value: string;
    /** The stable English id of the clicked button. */
    button: string;
    /** The displayed label of the clicked button. */
    buttonLabel: string;
}

/**
 * Options for the password dialog.
 *
 * @example
 * const password = await app.ui.password({ mode: "encrypt" });
 */
export interface IPasswordOptions {
    /** Dialog mode: "encrypt" and "change" show the confirm field, "decrypt" does not. Defaults to "decrypt". */
    mode?: "encrypt" | "decrypt" | "change";
    /** Optional explanatory text shown above the password field — use it to say WHAT is being
     *  encrypted/decrypted and WHY the dialog appeared, so an unexpected prompt isn't confusing. */
    message?: string;
}

/**
 * Editor options for the text dialog.
 */
export interface ITextDialogEditorOptions {
    /** Monaco language for syntax highlighting. Defaults to "plaintext". */
    language?: string;
    /** Word wrap mode. Defaults to "on". */
    wordWrap?: "on" | "off" | "wordWrapColumn" | "bounded";
    /** Show minimap. Defaults to false. */
    minimap?: boolean;
    /** Line numbers display. Defaults to "off". */
    lineNumbers?: "on" | "off" | "relative" | "interval";
}

/**
 * Options for the text dialog.
 *
 * @example
 * const result = await app.ui.textDialog({ title: "Edit", text: "Hello", readOnly: false });
 */
export interface ITextDialogOptions {
    /** Dialog title. Defaults to "". */
    title?: string;
    /** Initial text content. Defaults to "". */
    text?: string;
    /** Button labels. Defaults to ["OK"]. */
    buttons?: string[];
    /** Whether text is read-only. Defaults to true. */
    readOnly?: boolean;
    /** Monaco editor options. */
    options?: ITextDialogEditorOptions;
    /** Dialog width in pixels. */
    width?: number;
    /** Dialog height in pixels. */
    height?: number;
}

/**
 * Result returned by the text dialog.
 */
export interface ITextDialogResult {
    /** The text content (final value if editable, or same as input if readOnly). */
    text: string;
    /** The stable English id of the clicked button. */
    button: string;
    /** The displayed label of the clicked button. */
    buttonLabel: string;
}

/**
 * Options for `app.ui.highlightElement()`.
 */
export interface IHighlightOptions {
    /** Explanatory text shown in the callout card. Omit (with no `title`) for a bare ring. */
    text?: string;
    /** Bold heading above the text. */
    title?: string;
    /** Highlight every match instead of only the first (capped at 20 rings). Defaults to false. */
    all?: boolean;
    /** Scroll the target into view first. Defaults to true. */
    scroll?: boolean;
    /** Reuse an id to replace an existing highlight instead of stacking a second one. */
    id?: string;
}

/**
 * Result of `app.ui.highlightElement()`. Always inspect `found` — a selector that matches
 * nothing is reported, not thrown.
 */
export interface IHighlightResult {
    /** The highlight's id — pass it to `clearHighlights(id)` to remove just this one. */
    id: string;
    /** Whether the selector matched anything. */
    found: boolean;
    /** How many elements the selector matched (may exceed the number highlighted). */
    count: number;
    /** How many were actually ringed (1 unless `all: true`; capped at 20). 0 when every match is hidden. */
    highlighted?: number;
    /** Why nothing was ringed although the selector matched. */
    reason?: string;
    /** The selector that was used. */
    selector: string | null;
    /** Present only when the selector was malformed or missing. */
    error?: string;
}

/** Notification type for toast alerts. */
export type NotificationType = "info" | "success" | "warning" | "error";

/** Options for `ui.notify()`. */
export interface INotifyOptions {
    /**
     * Keep the toast until the user closes or clicks it, instead of closing it after a few
     * seconds. Use for messages the user must read in full. Error toasts always stay.
     */
    persistent?: boolean;
}

/** Plain data for one toast alert currently held by the notification bar. */
export interface IAlert {
    /** Stable key for this alert during the renderer session. */
    readonly key: number;
    /** Alert severity. */
    readonly type: NotificationType;
    /** Text displayed in the toast. */
    readonly message: string;
    /** Time when the alert was created, as milliseconds since Unix epoch. */
    readonly createdAt: number;
    /** Whether this alert is drawn: every transient one and the newest three that stay (errors and persistent ones). */
    readonly visible: boolean;
    /** Set for agents when the text is hidden (the toast of a private page of the user). */
    readonly hidden?: boolean;
}

/** Read and dismiss the toast notifications held by this renderer window. */
export interface IAlerts {
    /** Return every held alert in insertion order, including alerts not currently rendered. */
    list(): IAlert[];
    /** Count all held alerts, optionally filtered by severity. */
    count(type?: NotificationType): number;
    /** Dismiss one alert and resolve the promise returned by its notify call. */
    close(key: number): boolean;
    /** Dismiss all held alerts, optionally filtered by severity, and return the number closed. */
    closeAll(type?: NotificationType): number;
}

/**
 * Dialogs and notifications.
 *
 * @example
 * const answer = await app.ui.confirm("Save changes?");
 * if (answer === "Yes") { ... } // The string is the stable English button id.
 *
 * app.ui.notify("File saved", "success");
 */
export interface IUserInterface {
    /** Read or dismiss toast notifications in this renderer window. */
    readonly alerts: IAlerts;

    /**
     * Show a confirmation dialog.
     * Returns the stable English button id, or `null` if dismissed.
     *
     * @example
     * const answer = await app.ui.confirm("Delete this item?");
     * if (answer === "Yes") { deleteItem(); }
     */
    confirm(message: string, options?: IConfirmOptions): Promise<string | null>;

    /**
     * Show an input dialog.
     * Returns the input result, or `null` if dismissed.
     *
     * @example
     * const result = await app.ui.input("Enter name:", { value: "default" });
     * if (result) { console.log(result.value); }
     */
    input(message: string, options?: IInputOptions): Promise<IInputResult | null>;

    /**
     * Show a password dialog.
     * Returns the entered password, or `null` if dismissed.
     *
     * @example
     * const password = await app.ui.password({ mode: "encrypt" });
     * if (password) { await app.shell.encryption.encrypt(data, password); }
     */
    password(options?: IPasswordOptions): Promise<string | null>;

    /**
     * Show a toast notification.
     * Resolves with `"clicked"` if the user clicks the notification, or `undefined` if it closes in another way.
     * At most three are shown. Of those that stay, older ones wait until there is a place; the others close earlier when newer ones come.
     * Can be used fire-and-forget (ignore the returned promise) or awaited for interaction.
     *
     * @example
     * app.ui.notify("Operation complete", "success");
     * app.ui.notify("Something went wrong", "error");
     *
     * const result = await app.ui.notify("Click me!", "info");
     * if (result === "clicked") { console.log("User clicked the notification"); }
     *
     * // Stays on screen until the user closes it
     * app.ui.notify("Read this carefully", "warning", { persistent: true });
     */
    notify(message: string, type?: NotificationType, options?: INotifyOptions): Promise<string | undefined>;

    /**
     * Show a text dialog with a Monaco editor.
     * Useful for displaying large text, error details, or getting multi-line input.
     * Returns the result, or `null` if dismissed.
     *
     * @example
     * // Read-only display
     * await app.ui.textDialog({ title: "Error Details", text: errorStack });
     *
     * // Editable with custom buttons and syntax highlighting
     * const result = await app.ui.textDialog({
     *     title: "Edit SQL",
     *     text: "SELECT * FROM users",
     *     readOnly: false,
     *     buttons: ["Execute", "Cancel"],
     *     options: { language: "sql" },
     * });
     * if (result?.button === "Execute") { runQuery(result.text); } // button is the English id; buttonLabel is presentation text.
     */
    textDialog(options: ITextDialogOptions): Promise<ITextDialogResult | null>;

    /**
     * Show a blocking progress overlay while a promise is pending.
     * The overlay auto-closes when the promise resolves or rejects.
     * Returns the same promise so the caller can await the result.
     *
     * The overlay appears after a 300ms delay — if the promise resolves faster,
     * no overlay is shown (avoids blinking for quick operations).
     *
     * For updatable labels, use `createProgress()` instead.
     *
     * @example
     * const data = await app.ui.showProgress(fetchData(), "Loading data...");
     */
    showProgress<T>(promise: Promise<T>, label?: string): Promise<T>;

    /**
     * Create a progress handle with an updatable label.
     * Call `progress.show(promise)` to display the overlay.
     *
     * @example
     * const progress = await app.ui.createProgress("Starting...");
     * async function run() {
     *     progress.label = "Loading files...";
     *     // ... work ...
     *     progress.label = "Processing...";
     * }
     * await progress.show(run());
     */
    createProgress(label?: string): Promise<IProgressHandle>;

    /**
     * Show a brief notification at the top right of the window, which goes by itself after
     * `timeout` milliseconds (default: 2000). Does not block user interaction.
     *
     * @example
     * app.ui.notifyProgress("Copied to clipboard");
     * app.ui.notifyProgress("Settings saved", 3000);
     */
    notifyProgress(label: string, timeout?: number): void;

    /**
     * Lock the screen with a blocking overlay. Returns an object with
     * a `release()` method to remove the lock.
     *
     * @example
     * const lock = await app.ui.addScreenLock();
     * try { await multiStepOperation(); }
     * finally { lock.release(); }
     */
    addScreenLock(): Promise<{ release: () => void }>;

    /**
     * Draw a highlight ring over an element in Persephone's own window, with an optional
     * card carrying your explanation and a Close button. Use it to *show* the user where
     * something is instead of describing it.
     *
     * Selectors for the app shell are listed in the UI guide — prefer a documented
     * `[data-name="…"]` over a hand-built selector. Check `found` in the result: a selector
     * that matches nothing returns `{ found: false }` rather than throwing.
     *
     * The user dismisses a highlight with its Close button or `Esc`.
     *
     * @example
     * // Point at the button that opens the sidebar
     * await app.ui.highlightElement(
     *     '[data-name="persephone-menu"]',
     *     "This opens the Menu Bar — your open tabs, recent files, and script library.",
     *     { title: "Menu" },
     * );
     *
     * @example
     * // Ring every open tab, no card
     * await app.ui.highlightElement('[data-name="page-tab"]', undefined, { all: true });
     */
    highlightElement(
        selector: string,
        text?: string,
        options?: IHighlightOptions,
    ): Promise<IHighlightResult>;

    /**
     * Remove one highlight by id, or all of them when called with no argument.
     * Returns how many were removed.
     *
     * @example
     * await app.ui.clearHighlights();
     */
    clearHighlights(id?: string): Promise<number>;
}
