import { app } from "../api/app";
import { fpResolve, isArchivePath, isAsarPath, isPlainLocalPath } from "../core/utils/file-path";
import { resolveActionablePoint, resolveElementLocator, runOnLocator } from "./locator";
import { checkElement, clickToFocus, uncheckElement } from "./mouse";
import { waitUntilEditable } from "./action-pipeline";
import { AUTOMATION_TIMEOUTS, clampAutomationTimeout } from "../../shared/automation-timeouts";
import { pressKey, typeMappedCharacter } from "./input";
import { typeText } from "./synthetic";
import { getRefSessionId, parseRef } from "./ref";
import { evaluateCandidateObject } from "./selector-execution";
import { looksLikeSecretField } from "./secret-field";
import { refSelectorSuffix } from "../../shared/locator-grammar";
import { errMessage } from "../../shared/utils";
import type { IAutomationTarget, ISyntheticInputHost } from "./types";
import type { ActionablePoint, ElementLocator, LocatorInput, MouseActionOptions } from "./locator";


export interface TypeActionOptions extends MouseActionOptions {
    slowly?: boolean;
    submit?: boolean;
}
export type FillFormField =
    | { name: string; locator: LocatorInput; action: "type"; value: string; options?: TypeActionOptions }
    | { name: string; locator: LocatorInput; action: "select"; value: string | string[]; options?: MouseActionOptions }
    | { name: string; locator: LocatorInput; action: "check" | "uncheck"; options?: MouseActionOptions };
async function selectEditableContent(
    cdp: ActionablePoint["cdp"], locator: ElementLocator, nth: number | undefined,
    sessionId: string | undefined, kind: string,
): Promise<void> {
    if (kind === "contenteditable") {
        // Focus and selection inside a shadow root are reported by that root.
        const ownsSelection = await runOnLocator<boolean>(cdp, locator, "action", nth, `
            const root = this.getRootNode();
            const selection = root.getSelection ? root.getSelection() : window.getSelection();
            return root.activeElement === this || (!!selection?.anchorNode && this.contains(selection.anchorNode));
        `);
        if (!ownsSelection) throw new Error("The contenteditable element does not own focus or the current selection.");
        // Select the editing host's content in the page, as Ctrl+A does there. A Ctrl+A key press
        // now takes the Electron input route (US-2123), which is not ordered with the CDP text
        // insertion that follows, so the replacement could land before the selection.
        await runOnLocator<void>(cdp, locator, "action", nth, `
            window.getSelection()?.selectAllChildren(this);
        `);
    } else {
        // Select on the located element itself, in its own frame. `document.activeElement` in the
        // top document is the <iframe> for a frame ref, so selecting it there selected nothing and
        // the typed text was inserted at the click point instead of replacing the value.
        await runOnLocator<void>(cdp, locator, "action", nth, `
            if (typeof this.select === 'function') { try { this.select(); } catch {} }
        `);
    }
}

async function fillResolvedElement(
    action: ActionablePoint, locator: ElementLocator, text: string, options: TypeActionOptions,
): Promise<void> {
    const nth = options.nth;
    const field = action.field!; // the point was resolved with `editable`
    if (field.kind === "native") {
        const valid = await runOnLocator<boolean>(action.cdp, locator, "action", nth, `
            const type = this.type;
            const probe = document.createElement('input'); probe.type = type; probe.value = ${JSON.stringify(text)};
            if (probe.value !== ${JSON.stringify(text)}) return false;
            const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
            descriptor?.set?.call(this, ${JSON.stringify(text)});
            this.dispatchEvent(new Event('input', { bubbles: true }));
            this.dispatchEvent(new Event('change', { bubbles: true }));
            return true;
        `);
        if (!valid) throw new Error(`Invalid value for <input type="${field.type}">.`);
        if (options.submit) await pressKey(action.cdp, "Enter", { sessionId: action.sessionId });
        return;
    }
    await selectEditableContent(action.cdp, locator, nth, action.sessionId, field.kind);
    if (!text) {
        await pressKey(action.cdp, "Delete", { sessionId: action.sessionId });
    } else if (options.slowly) {
        for (const character of text) {
            if (!await typeMappedCharacter(action.cdp, character, action.sessionId)) {
                await action.cdp.send("Input.insertText", { text: character }, action.sessionId);
            }
        }
    } else {
        await action.cdp.send("Input.insertText", { text }, action.sessionId);
    }
    if (options.submit) await pressKey(action.cdp, "Enter", { sessionId: action.sessionId });
}

/** Fill a text-editable element using trusted CDP input by default. */
export async function typeTextInto(
    target: IAutomationTarget & ISyntheticInputHost,
    locator: ElementLocator,
    text: string,
    options: TypeActionOptions = {},
): Promise<void> {
    if (options.synthetic) {
        await typeText(target, { selector: "selector" in locator ? locator.selector : undefined,
            ref: "ref" in locator ? locator.ref : undefined, text, tabId: options.tabId,
            slowly: options.slowly, submit: options.submit, synthetic: true });
        return;
    }
    const timeout = clampAutomationTimeout("action", options.timeout ?? AUTOMATION_TIMEOUTS.action.defaultMs);
    const deadline = Date.now() + timeout;
    await clickToFocus(target, locator, { ...options, editable: true }, async (action) => {
        await waitUntilEditable(action, locator, options, deadline, timeout);
        await fillResolvedElement(action, locator, text, options);
    });
}

const MAX_LISTED_OPTIONS = 10;
const MAX_OPTION_TEXT = 60;

interface SelectMiss {
    missing: unknown;
    total: number;
    options: { label: string; value: string }[];
    autocomplete: string | null;
    name: string | null;
    id: string;
}

/** Names what the control offers, except for one that looks like it holds a secret. */
function noOptionMessage(miss: SelectMiss): string {
    const message = `No option with value or label ${JSON.stringify(miss.missing)}.`;
    if (looksLikeSecretField(miss) || miss.total === 0) return message;
    const listed = miss.options.map(option => `${JSON.stringify(option.label)} (value ${JSON.stringify(option.value)})`);
    const more = miss.total - miss.options.length;
    return `${message} Options: ${listed.join(", ")}${more > 0 ? `, and ${more} more` : ""}.`;
}

/** Select by option value, else by option label. */
export async function selectOption(
    target: IAutomationTarget,
    locator: ElementLocator,
    value: string | string[],
    options: MouseActionOptions = {},
): Promise<void> {
    // Programmatic (Playwright semantics): visible + enabled + stable, but no pointer hit-test.
    const action = await resolveActionablePoint(target, locator, { ...options, hitTest: false });
    const values = Array.isArray(value) ? value : [value];
    if (values.length === 0) throw new Error("At least one select value is required.");
    const miss = await runOnLocator<SelectMiss | null>(action.cdp, locator, "action", options.nth, `
        if (this.localName !== 'select') throw new Error('Expected a <select> element.');
        const options = [...this.options];
        const text = value => String(value).replace(/[\\u200b\\u00ad]/g, '').trim().replace(/\\s+/g, ' ');
        const label = option => text(option.label || option.text);
        const cut = value => value.length > ${MAX_OPTION_TEXT} ? value.slice(0, ${MAX_OPTION_TEXT}) + '…' : value;
        const chosen = new Set();
        for (const value of ${JSON.stringify(values)}) {
            const byValue = options.filter(option => option.value === value);
            const matches = byValue.length ? byValue
                : options.filter(option => typeof value === 'string' && label(option) === text(value)).slice(0, 1);
            if (!matches.length) return {
                missing: value, total: options.length,
                options: options.slice(0, ${MAX_LISTED_OPTIONS}).map(option => ({ label: cut(label(option)), value: cut(option.value) })),
                autocomplete: this.getAttribute('autocomplete'), name: this.getAttribute('name'), id: this.id,
            };
            for (const option of matches) chosen.add(option);
        }
        if (!this.multiple && ${values.length} > 1) throw new Error('Cannot select multiple values on a single-select element.');
        for (const option of options) option.selected = chosen.has(option);
        this.dispatchEvent(new Event('input', { bubbles: true }));
        this.dispatchEvent(new Event('change', { bubbles: true }));
        return null;
    `);
    if (miss) throw new Error(noOptionMessage(miss));
}

/** Fill named fields in order, stopping at and naming the first failure. */
export async function fillForm(target: IAutomationTarget & ISyntheticInputHost, fields: FillFormField[]): Promise<void> {
    if (!Array.isArray(fields)) throw new Error("fillForm expects an array of fields.");
    for (const field of fields) {
        if (!field || typeof field.name !== "string" || !field.name.trim()) throw new Error("Every fillForm field requires a human-readable name.");
        try {
            const locator = resolveElementLocator(field.locator);
            switch (field.action) {
                case "type":
                    if (typeof field.value !== "string") throw new Error("type action requires a string value.");
                    await typeTextInto(target, locator, field.value, field.options);
                    break;
                case "select":
                    if (typeof field.value !== "string" && (!Array.isArray(field.value) || field.value.some(value => typeof value !== "string"))) {
                        throw new Error("select action requires a string or string array value.");
                    }
                    await selectOption(target, locator, field.value, field.options);
                    break;
                case "check": await checkElement(target, locator, field.options); break;
                case "uncheck": await uncheckElement(target, locator, field.options); break;
                default: throw new Error("action must be type, select, check, or uncheck.");
            }
        } catch (error: unknown) {
            throw new Error(`fillForm field ${JSON.stringify(field.name)}: ${errMessage(error, "Operation failed.")}`, { cause: error });
        }
    }
}

/** Assign validated local paths directly to one file input, including hidden inputs. */
export async function setInputFiles(
    target: IAutomationTarget, locator: ElementLocator, paths: string[], options: { tabId?: string } = {},
): Promise<void> {
    if (!Array.isArray(paths) || paths.length === 0 || paths.some(path => typeof path !== "string" || !path.trim())) {
        throw new Error("setInputFiles expects one or more local file paths.");
    }
    const cdp = target.cdp(options.tabId);
    let sessionId = "ref" in locator ? getRefSessionId(cdp, locator.ref) : undefined;
    // DOM.getDocument first: it enables the DOM agent, which every DOM.* call below needs.
    await cdp.send("DOM.getDocument", { depth: 0 }, sessionId);
    let backendNodeId: number;
    if ("ref" in locator) {
        backendNodeId = parseRef(locator.ref).backendNodeId;
    } else {
        const selector = locator.selector;
        const found = await evaluateCandidateObject(cdp, selector, `(resolve) => {
            const { selected } = selectTargets(resolve, 'read', { ambiguous: count => 'Ambiguous selector "' + ${JSON.stringify(selector)} + '": ' + count + ' matches. Use a ref or narrow the selector.' });
            if (!selected.length) throw new Error('Element not found: ' + ${JSON.stringify(selector + refSelectorSuffix(selector))});
            return selected[0];
        }`);
        const { objectId } = found;
        try {
            // A frame= step can lead into the session of a cross-site frame.
            if (found.sessionId !== sessionId) {
                sessionId = found.sessionId;
                await cdp.send("DOM.getDocument", { depth: 0 }, sessionId);
            }
            const described = await cdp.send("DOM.describeNode", { objectId }, sessionId);
            backendNodeId = described.node.backendNodeId;
        } finally {
            await cdp.send("Runtime.releaseObject", { objectId }, sessionId).catch((): undefined => undefined);
        }
    }
    const node = await cdp.send("DOM.describeNode", { backendNodeId }, sessionId);
    const attributes = node.node?.attributes as string[] | undefined;
    const typeIndex = attributes?.findIndex((value, index) => index % 2 === 0 && value === "type") ?? -1;
    const inputType = typeIndex >= 0 ? attributes?.[typeIndex + 1]?.toLowerCase() : "text";
    if (node.node?.nodeName?.toLowerCase() !== "input" || inputType !== "file") {
        throw new Error("setInputFiles requires an <input type=\"file\"> element.");
    }
    const files: string[] = [];
    for (const suppliedPath of paths) {
        if (!isPlainLocalPath(suppliedPath)) {
            throw new Error(`Upload path must be an ordinary local file: ${suppliedPath}`);
        }
        const filePath = fpResolve(suppliedPath);
        if (isArchivePath(filePath) || isAsarPath(filePath)) {
            throw new Error(`Upload path must be an ordinary local file: ${suppliedPath}`);
        }
        const stat = await app.fs.stat(filePath);
        if (!stat.exists) throw new Error(`Upload file does not exist: ${filePath}`);
        if (stat.isDirectory) throw new Error(`Upload path is a directory: ${filePath}`);
        files.push(filePath);
    }
    await cdp.send("DOM.setFileInputFiles", { files, backendNodeId }, sessionId);
}

export async function clearElement(target: IAutomationTarget & ISyntheticInputHost, locator: ElementLocator, options: MouseActionOptions = {}): Promise<void> {
    await typeTextInto(target, locator, "", options);
}

