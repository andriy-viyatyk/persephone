import { callOnRef } from "./ref";
import { pressKey } from "./input";
import { evaluateWithCandidates } from "./selector-execution";
import { FRAME_PLACE_SOURCE } from "./frame-geometry";
import { setNativeInputValue } from "../../shared/automation-page-primitives";
import { refSelectorSuffix } from "../../shared/locator-grammar";
import type { CdpSession } from "./CdpSession";
import type { IAutomationTarget, ISyntheticInputHost } from "./types";


/** Element kind used by the explicitly synthetic legacy fill path. */
type ElementKind = "input" | "textarea" | "contentEditable" | "unknown";

/** Select the content of the focused field, also of one inside a shadow root. */
const SELECT_FOCUSED_FIELD = `(() => {
    let el = document.activeElement;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    if (el && el.select) el.select();
})()`;

/** What the focus step found. `typed`: it has also typed the text already. */
interface IFocusedField { kind: ElementKind; framed: boolean; typed: boolean }

/**
 * Page code that focuses `el` and answers `IFocusedField`. A field of a frame that takes its text by insertion is
 * typed into here, in its own document: the host's insertText goes to the main document, and into a cross-site frame
 * it crashes the page.
 */
function focusFieldSource(text: string, slowly: boolean, rootFrameDepth: number): string {
    return `el.scrollIntoView({ block: 'center' });
        el.focus();
        ${FRAME_PLACE_SOURCE}
        const kind = el.tagName === 'INPUT' ? 'input' : el.tagName === 'TEXTAREA' ? 'textarea'
            : el.isContentEditable ? 'contentEditable' : 'unknown';
        const framed = depth > ${rootFrameDepth};
        const typed = framed && (${slowly} || kind === 'contentEditable');
        if (typed) {
            const owner = el.ownerDocument;
            if (typeof el.select === 'function') el.select(); else owner.execCommand('selectAll');
            const text = ${JSON.stringify(text)};
            if (!text) owner.execCommand('delete');
            else for (const part of ${slowly ? "text" : "[text]"}) owner.execCommand('insertText', false, part);
        }
        return { kind, framed, typed };`;
}

// ── Public API ──────────────────────────────────────────────────────

/**
 * Resolve and focus an element only for the explicitly requested synthetic fill path.
 */
async function focusElementBySelector(cdp: CdpSession, selector: string, focusField: string): Promise<IFocusedField> {
    return await evaluateWithCandidates(cdp, selector, `(resolve) => {
        // Legacy synthetic compatibility picks the first selector match, preferring a visible
        // alternative only when that first match is hidden. Trusted operations use strict locators.
        const { all, selected } = selectTargets(resolve, 'first');
        let el = selected[0];
        if (!el) throw new Error('Element not found: ' + ${JSON.stringify(selector + refSelectorSuffix(selector))});
        // In this explicitly synthetic route only, if the first match is hidden, try a visible alternative.
        if (el.offsetHeight === 0 || getComputedStyle(el).display === 'none') {
            for (const candidate of all) {
                if (candidate.offsetHeight > 0 && getComputedStyle(candidate).display !== 'none') {
                    el = candidate;
                    break;
                }
            }
        }
        ${focusField}
    }`);
}

/**
 * The same for a ref (backendDOMNodeId).
 */
async function focusElementByRef(cdp: CdpSession, ref: string, focusField: string): Promise<IFocusedField> {
    return await callOnRef(cdp, ref, `function() { const el = this; ${focusField} }`, true);
}

/**
 * Fill a form control via direct value assignment for synthetic compatibility.
 * For <textarea>, uses the native prototype setter to bypass framework interception
 * (e.g., Gmail ignores regular .value assignment on its textarea).
 */
async function fillInput(cdp: CdpSession, selector: string | undefined, ref: string | undefined, text: string): Promise<void> {
    const t = JSON.stringify(text);
    const fillCode = `
        this.scrollIntoView({ block: 'center' });
        this.focus();
        (${setNativeInputValue.toString()})(this, ${t});
    `;
    if (selector) {
        await evaluateWithCandidates(cdp, selector, `(resolve) => {
            const el = selectTargets(resolve, 'first').selected[0];
            if (!el) throw new Error('Element not found: ' + ${JSON.stringify(selector + refSelectorSuffix(selector))});
            (function() { ${fillCode} }).call(el);
        }`);
    } else if (ref) {
        await callOnRef(cdp, ref, `function() { ${fillCode} }`);
    }
}

/**
 * Fill a <textarea> or contentEditable element via Electron's webview.insertText() for synthetic compatibility.
 * Selects all existing content first, then inserts new text.
 * The element must already be focused via focusElement.
 *
 * The legacy synthetic path uses this because:
 * - <textarea>: Frameworks (Gmail) may ignore programmatic .value changes
 * - contentEditable: .value doesn't exist, and Trusted Types may block DOM assignment
 * - webview.insertText() works like real typing at the Chromium level
 */
async function fillWithInsertText(
    cdp: CdpSession,
    target: IAutomationTarget & ISyntheticInputHost,
    elementKind: ElementKind,
    text: string,
    tabId?: string,
): Promise<void> {
    // Select all existing content
    if (elementKind === "textarea") {
        await cdp.evaluate(SELECT_FOCUSED_FIELD);
    } else {
        await cdp.evaluate("document.execCommand('selectAll')");
    }
    if (text) {
        // Retain the legacy native insertion behavior for synthetic callers.
        await target.insertText(text, tabId);
    } else {
        await cdp.evaluate("document.execCommand('delete')");
    }
}

/**
 * Type text character by character via Electron's webview.insertText() for synthetic callers.
 * Works on both input/textarea and contentEditable.
 * The element must already be focused.
 */
async function typeSlowly(
    cdp: CdpSession,
    target: IAutomationTarget & ISyntheticInputHost,
    elementKind: ElementKind,
    text: string,
    tabId?: string,
): Promise<void> {
    if (elementKind === "input" || elementKind === "textarea") {
        await cdp.evaluate(SELECT_FOCUSED_FIELD);
    } else {
        await cdp.evaluate("document.execCommand('selectAll')");
    }
    if (text) {
        // Type character by character via webview.insertText()
        for (const char of text) {
            await target.insertText(char, tabId);
        }
    } else {
        await cdp.evaluate("document.execCommand('delete')");
    }
}

// ── Unified Type Command ────────────────────────────────────────────

/** Options for the type command (matches Playwright MCP browser_type). */
export interface TypeOptions {
    /** CSS selector for the target element. */
    selector?: string;
    /** Element ref from accessibility snapshot (e.g. "e52"). */
    ref?: string;
    /** Text to type. */
    text: string;
    /** Target tab, defaulting to the active tab. */
    tabId?: string;
    /** Type one character at a time (triggers key handlers). Default: false (bulk fill). */
    slowly?: boolean;
    /** Press Enter after typing. Default: false. */
    submit?: boolean;
    /** Keep the legacy DOM/value path for pages that explicitly request it. */
    synthetic?: boolean;
}

/**
 * Retain the legacy synthetic type path for callers that explicitly request { synthetic: true }.
 *
 * It detects element type and uses the previous value/insertText strategy:
 * - <input>/<textarea> default: el.value = text (atomic, fast)
 * - <input>/<textarea> slowly: webview.insertText() char by char
 * - contentEditable default: selectAll + webview.insertText() (bulk)
 * - contentEditable slowly: webview.insertText() char by char
 *
 * @param target - Browser automation target (provides webview access)
 * @param options - Type options (selector/ref, text, slowly, submit)
 */
export async function typeText(target: IAutomationTarget & ISyntheticInputHost, options: TypeOptions): Promise<void> {
    const { selector, ref, text, tabId, slowly, submit } = options;
    if (!selector && !ref) throw new Error("Missing 'selector' or 'ref' parameter");

    await target.ensureReady?.(tabId);
    const cdp = target.cdp(tabId);

    // The old synthetic path still asks Electron to focus the host before DOM evaluation.
    await target.focusWebview(tabId);

    // The selector/ref check above guarantees ref when selector is absent.
    // Detect element type
    const focusField = focusFieldSource(text, slowly === true, target.automationCapabilities.rootFrameDepth);
    const { kind: elementKind, framed, typed } = selector
        ? await focusElementBySelector(cdp, selector, focusField)
        : await focusElementByRef(cdp, ref!, focusField);

    // Fill using the appropriate strategy
    if (typed) {
        // A field of a frame is filled by the focus step.
    } else if (slowly) {
        await typeSlowly(cdp, target, elementKind, text, tabId);
    } else if (elementKind === "input" || elementKind === "textarea") {
        // Atomic focus + value assignment via native setter (prevents focus interception)
        await fillInput(cdp, selector, ref, text);
    } else if (elementKind === "contentEditable") {
        await fillWithInsertText(cdp, target, elementKind, text, tabId);
    } else {
        // Legacy synthetic compatibility retains the old unknown-element value-setter fallback.
        await fillInput(cdp, selector, ref, text);
    }

    // Submit (press Enter) if requested
    if (submit) {
        // A key without a target follows the focus into frames of the same process only.
        const on = ref ? { locator: { ref } } : framed ? { locator: { selector: selector! }, nth: 0 } : undefined;
        await pressKey(cdp, "Enter", { synthetic: options.synthetic, on });
    }
}
