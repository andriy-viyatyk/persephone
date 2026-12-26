import type {
    IBrowserActionOptions, IBrowserCheckOptions, IBrowserClickOptions, IBrowserConsoleLevel, IBrowserConsoleMessage,
    IBrowserCoordinateOptions, IBrowserDragDestination, IBrowserDragOptions, IBrowserDragTimingOptions,
    IBrowserElementLocator, IBrowserEvaluateFunction, IBrowserEvaluateOptions, IBrowserFormField,
    IBrowserHoverOptions, IBrowserJsonValue, IBrowserKeyboardOptions, IBrowserLocatorReadOptions,
    IBrowserMousePosition, IBrowserMouseMoveOptions, IBrowserNetworkRequest, IBrowserNetworkRequestsOptions,
    IBrowserPageError, IBrowserPointerOptions, IBrowserPointerTarget, IBrowserQueryOptions, IBrowserQueryResult,
    IBrowserResponse, IBrowserResponseWaitOptions, IBrowserScreenshot, IBrowserScreenshotOptions,
    IBrowserSelectOptions, IBrowserTypeOptions, IBrowserWaitForFunctionOptions, IBrowserWaitState,
    IBrowserWheelDelta, IBrowserWheelOptions,
} from "./browser-editor";

/** Options that target a specific tab (browser tab, popup, or board frame) where the host has them. */
export interface ITabOption { tabId?: string }
/** Options for wait members: `timeout` in milliseconds. */
export interface IWaitOptions extends ITabOption { timeout?: number }
/** Exactly one of selector, text, textGone, time. */
export interface IWaitForOptions extends IWaitOptions {
    /** Any locator. A ref whose element is gone counts as detached. */
    selector?: IBrowserElementLocator;
    state?: IBrowserWaitState;
    /** `text` and `textGone` also read open shadow roots. */
    text?: string;
    textGone?: string;
    time?: number;
}

/** Automation members shared by browser pages, boards and `window.screen`. */
export interface IAutomationMethods {
    /** Wait for one selector, text, textGone, or time condition; selector state defaults to attached. */
    waitFor(options: IWaitForOptions): Promise<void>;
    /**
     * Get an accessibility snapshot of the page as a YAML-like tree.
     * Format matches Playwright MCP's browser_snapshot output. It may begin with
     * `# <overlay>` when a modal covers the page. Pass a returned ref explicitly as
     * `{ ref: "e52" }`; plain strings accept CSS (also css=), text=, role=, label=, placeholder=, testid=, title= or alt=.
     * `values: false` leaves field values out; recognized password fields are always masked.
     *
     * @example
     * const snapshot = await browser.snapshot();
     * // - heading "Page Title" [level=1] [ref=e40]
     * // - textbox "Search" [ref=e52]
     * // - button "Submit" [ref=e65]
     * await browser.snapshot({ interactive: true });
     * await browser.snapshot({ root: { ref: "e40" }, maxChars: 8000 });
     */
    snapshot(options?: ITabOption & { root?: IBrowserElementLocator; interactive?: boolean; maxNodes?: number; maxChars?: number; values?: boolean }): Promise<string>;
    /** Focus a visible element without dispatching pointer input. */
    focus(locator: IBrowserElementLocator, options?: IBrowserActionOptions): Promise<void>;
    /** Trusted click at viewport CSS pixels from the top-left. */
    clickAt(position: IBrowserMousePosition, options?: IBrowserCoordinateOptions): Promise<void>;
    /** Trusted drag between viewport CSS pixel coordinates. */
    dragTo(points: { from: IBrowserMousePosition; to: IBrowserMousePosition }, options?: IBrowserDragTimingOptions): Promise<void>;
    /** Move to a locator (with hover actionability) or viewport CSS pixel point and press a button (left by default); the button stays held until mouseUp. */
    mouseDown(target: IBrowserPointerTarget, options?: IBrowserPointerOptions): Promise<void>;
    /** Move to a locator or viewport CSS pixel point; steps defaults to one and preserves held-button state. */
    mouseMove(target: IBrowserPointerTarget, options?: IBrowserMouseMoveOptions): Promise<void>;
    /** Release the selected held button (left by default); omit target to release at the last pointer point. */
    mouseUp(target?: IBrowserPointerTarget, options?: IBrowserPointerOptions): Promise<void>;
    /** Send trusted wheel deltas in CSS pixels at target or the last tracked pointer point. */
    wheel(delta: IBrowserWheelDelta, target?: IBrowserPointerTarget, options?: IBrowserWheelOptions): Promise<void>;
    /** Count resolver matches immediately; nth selects a zero-based match among all matches (hidden included). */
    count(locator: IBrowserElementLocator, options?: IBrowserLocatorReadOptions): Promise<number>;
    /** Read visibility immediately; zero matches returns false and multiple matches (hidden included) are strict. */
    isVisible(locator: IBrowserElementLocator, options?: IBrowserLocatorReadOptions): Promise<boolean>;
    /** Read enabled state immediately using native disabled and inherited aria-disabled rules. */
    isEnabled(locator: IBrowserElementLocator, options?: IBrowserLocatorReadOptions): Promise<boolean>;
    /** Read native or supported ARIA checked state immediately. */
    isChecked(locator: IBrowserElementLocator, options?: IBrowserLocatorReadOptions): Promise<boolean>;
    /** Read untrimmed innerText from one HTML element among all matches (hidden included). */
    innerText(locator: IBrowserElementLocator, options?: IBrowserLocatorReadOptions): Promise<string>;
    /** Read innerText for every resolver match (hidden included), in resolver order. */
    allInnerTexts(locator: IBrowserElementLocator, options?: IBrowserLocatorReadOptions): Promise<string[]>;
    /** Read a visible element's CSS-pixel box relative to the target viewport, or null when it is not visible; several matches fail. */
    boundingBox(locator: IBrowserElementLocator, options?: IBrowserLocatorReadOptions): Promise<{ x: number; y: number; width: number; height: number } | null>;
    /** Capture bounded element fields; role and name are Chromium accessibility facts. */
    query(locator: IBrowserElementLocator, options?: IBrowserQueryOptions): Promise<IBrowserQueryResult>;
    /** Poll a page function until it returns a truthy JSON value or the timeout expires. */
    waitForFunction(fn: string | IBrowserEvaluateFunction, options?: IBrowserWaitForFunctionOptions): Promise<IBrowserJsonValue>;
    /**
     * Run JavaScript in the page and return the result.
     * Supports async expressions (awaited automatically). A code string may use `await` at top level:
     * it then runs as in the DevTools console (end with the value, no `return`).
     */
    evaluate(expression: string | IBrowserEvaluateFunction, options?: IBrowserEvaluateOptions): Promise<unknown>;
    /** Click by CSS, text=, role=, label=, placeholder=, testid=, title=, alt= locator or ref using trusted mouse input by default. */
    click(locator: IBrowserElementLocator, options?: IBrowserClickOptions): Promise<void>;
    /** Move the pointer over a CSS, text=, role=, label=, placeholder=, testid=, title=, alt= locator or ref. */
    hover(locator: IBrowserElementLocator, options?: IBrowserHoverOptions): Promise<void>;
    /**
     * Type text into an input/textarea. Clears existing value first.
     * Dispatches input and change events for framework compatibility.
     * Throws if not found.
     */
    type(locator: IBrowserElementLocator, text: string, options?: IBrowserTypeOptions): Promise<void>;
    /** Select options of a <select> element: each string is an option's value, else its label. Throws if not found. */
    select(locator: IBrowserElementLocator, values: string | string[], options?: IBrowserSelectOptions): Promise<void>;
    /** Check a checkbox or radio button. Throws if not found. */
    check(locator: IBrowserElementLocator, options?: IBrowserCheckOptions): Promise<void>;
    /** Uncheck a checkbox. Throws if not found. */
    uncheck(locator: IBrowserElementLocator, options?: IBrowserCheckOptions): Promise<void>;
    /** Clear the value of an input/textarea. Throws if not found. */
    clear(locator: IBrowserElementLocator, options?: IBrowserTypeOptions): Promise<void>;
    /** Drag between actionable elements. Not into or out of a cross-site frame. */
    drag(source: IBrowserElementLocator, destination: IBrowserDragDestination, options?: IBrowserDragOptions): Promise<void>;
    /** Fill named locator actions in order, stopping at the first failing field. */
    fillForm(fields: IBrowserFormField[]): Promise<void>;
    /** Assign local files directly to an input[type=file], including hidden inputs. */
    setInputFiles(locator: IBrowserElementLocator, paths: string[], options?: ITabOption): Promise<void>;
    /** Capture the target as a PNG; unavailable sessions return undefined. */
    screenshot(options?: IBrowserScreenshotOptions): Promise<IBrowserScreenshot | undefined>;
    /** Get request history. Response bodies require includeBodies and may contain secrets. */
    networkRequests(options?: IBrowserNetworkRequestsOptions): Promise<IBrowserNetworkRequest[]>;
    /** Arm before the triggering action. A string is the exact URL or a glob (`*` stops at `/`, `**` crosses it); one that starts with `/` is compared with the path on any host. Resolves on the final response's headers; with `includeBody`, once its body finishes loading. */
    waitForResponse(urlOrRegex: string | RegExp | { regex: string; flags?: string }, options?: IBrowserResponseWaitOptions): Promise<IBrowserResponse>;
    /** Read recent copied console records, optionally filtered by epoch-millisecond receipt time and level. */
    consoleMessages(options?: ITabOption & { since?: number; level?: IBrowserConsoleLevel }): Promise<IBrowserConsoleMessage[]>;
    /** Read recent uncaught page exceptions. */
    pageErrors(options?: ITabOption): Promise<IBrowserPageError[]>;
    /**
     * Press a key or key combination via CDP.
     * `key` is one character or a key name (Enter, Tab, Escape, ArrowLeft, F5, ...; any case), after optional
     * Control, Alt, Shift, Meta joined by "+": "Control+a", "Shift+1" (types "!"), "Control++" (the plus key).
     * An unknown name is an error.
     */
    pressKey(key: string, options?: IBrowserKeyboardOptions): Promise<void>;
    /** Hold one key (no "+" chord); pair with keyUp. Held modifiers also apply to click, wheel and drag. */
    keyDown(key: string, options?: IBrowserKeyboardOptions): Promise<void>;
    /** Release one key held by keyDown. */
    keyUp(key: string, options?: IBrowserKeyboardOptions): Promise<void>;
}
