import { frameNumber, getRefSessionId, resolveRef } from "./ref";
import type { CdpSession } from "./CdpSession";
import { cdpExceptionMessage } from "./CdpSession";
import { refSelectsElement, runOnLocator, runOnReadMatches, type ElementLocator } from "./locator";
import { boxInPage, findRefFrames, FRAME_PLACE_SOURCE, type IFrameHop } from "./frame-geometry";
import { VISIBLE_FN } from "./page-scripts";
import { evaluateCandidateCollection } from "./selector-execution";
import type { IAutomationTarget } from "./types";

export type LocatorReadOptions = { nth?: number; tabId?: string };
export type LocatorQueryField = "role" | "name" | "text" | "visible" | "enabled" | "checked" | "tag" | "ref" | "value" | "attributes";
export interface LocatorQueryOptions extends LocatorReadOptions { fields?: LocatorQueryField[] }
export interface LocatorBoundingBox { x: number; y: number; width: number; height: number }
export interface LocatorQueryResult { matches: Array<Record<string, unknown>>; truncated: boolean }

const QUERY_FIELDS: readonly LocatorQueryField[] = ["role", "name", "text", "visible", "enabled", "checked", "tag", "ref", "value", "attributes"];
const DEFAULT_QUERY_FIELDS: readonly LocatorQueryField[] = ["role", "name", "text", "visible", "enabled", "checked", "tag", "ref"];
const MAX_QUERY_MATCHES = 200;
const STATE_FN = `const disabledByAria = el => { for (let node = el; node; node = node.parentElement ?? node.getRootNode().host) if (node.getAttribute('aria-disabled') === 'true') return true; return false; };
const enabledState = el => {
    if (disabledByAria(el)) return false;
    if (el instanceof HTMLButtonElement || el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement || el instanceof HTMLOptionElement || el instanceof HTMLOptGroupElement || el instanceof HTMLFieldSetElement) return !el.matches(':disabled');
    return true;
};
const checkedState = el => {
    if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) return el.checked;
    const role = el.getAttribute('role');
    if (!['checkbox', 'radio', 'switch', 'menuitemcheckbox', 'menuitemradio'].includes(role)) throw new Error('Element is not a supported checkbox or radio control.');
    const value = el.getAttribute('aria-checked');
    if (value === 'true') return true;
    if (value === 'false') return false;
    if (value === 'mixed') throw new Error('Element has mixed checked state, which is not supported.');
    throw new Error('Element has no valid aria-checked state.');
};`;

function validateNth(nth: number | undefined): void {
    if (nth !== undefined && (!Number.isSafeInteger(nth) || nth < 0)) throw new Error("{ nth } must be a non-negative safe integer.");
}

type ScalarOperation = "isVisible" | "isEnabled" | "isChecked" | "innerText" | "boundingBox";

function operationBody(operation: ScalarOperation): string {
    if (operation === "isVisible") return `${VISIBLE_FN} return visible(el);`;
    if (operation === "isEnabled") return `${STATE_FN} return enabledState(el);`;
    if (operation === "isChecked") return `${STATE_FN} return checkedState(el);`;
    if (operation === "innerText") return "if (!(el instanceof HTMLElement)) throw new Error('innerText is only supported for HTML elements; read others with evaluate(), or getText() on a browser page.'); return el.innerText;";
    return `${VISIBLE_FN} ${FRAME_PLACE_SOURCE} const rect = el.getBoundingClientRect(); if (!visible(el) || !rect.width || !rect.height) return null; return { x: rect.left, y: rect.top, width: rect.width, height: rect.height, depth, view };`;
}

async function scalar<T>(
    target: IAutomationTarget, locator: ElementLocator, operation: ScalarOperation, options: LocatorReadOptions = {},
    placed?: (place: { sessionId?: string; chain: IFrameHop[] }) => void,
): Promise<T> {
    validateNth(options.nth);
    return runOnLocator<T>(target.cdp(options.tabId), locator, "read", options.nth, `const el = this; ${operationBody(operation)}`,
        { operation, placed, missing: operation === "isVisible" ? { value: false } : operation === "boundingBox" ? { value: null } : undefined });
}

export function locatorCount(target: IAutomationTarget, locator: ElementLocator, options?: LocatorReadOptions): Promise<number> {
    validateNth(options?.nth);
    return runOnReadMatches<number>(target.cdp(options?.tabId), locator, options?.nth, "return matches.length;");
}

export async function locatorAllInnerTexts(target: IAutomationTarget, locator: ElementLocator, options?: LocatorReadOptions): Promise<string[]> {
    validateNth(options?.nth);
    return runOnReadMatches<string[]>(target.cdp(options?.tabId), locator, options?.nth,
        "return matches.map(el => el instanceof HTMLElement ? el.innerText : '');");
}

export const locatorIsVisible = (target: IAutomationTarget, locator: ElementLocator, options?: LocatorReadOptions) => scalar<boolean>(target, locator, "isVisible", options);
export const locatorIsEnabled = (target: IAutomationTarget, locator: ElementLocator, options?: LocatorReadOptions) => scalar<boolean>(target, locator, "isEnabled", options);
export const locatorIsChecked = (target: IAutomationTarget, locator: ElementLocator, options?: LocatorReadOptions) => scalar<boolean>(target, locator, "isChecked", options);
export const locatorInnerText = (target: IAutomationTarget, locator: ElementLocator, options?: LocatorReadOptions) => scalar<string>(target, locator, "innerText", options);

export async function locatorBoundingBox(target: IAutomationTarget, locator: ElementLocator, options?: LocatorReadOptions): Promise<LocatorBoundingBox | null> {
    let place: { sessionId?: string; chain: IFrameHop[] } = { chain: [] };
    const result = await scalar<(LocatorBoundingBox & { depth: number; view: [number, number] }) | null>(
        target, locator, "boundingBox", options, (found) => { place = found; });
    if (!result) return null;
    const { x, y, width, height, depth, view } = result;
    const cdp = target.cdp(options?.tabId);
    if ("ref" in locator && depth > target.automationCapabilities.rootFrameDepth) {
        place = { sessionId: getRefSessionId(cdp, locator.ref), chain: await findRefFrames(cdp, locator.ref) };
    }
    if (!place.chain.length) return { x, y, width, height };
    return boxInPage(cdp, place.sessionId, { chain: place.chain, view }, { x, y, width, height });
}

export function validateLocatorQueryFields(fields: unknown): LocatorQueryField[] {
    if (fields === undefined) return [...DEFAULT_QUERY_FIELDS];
    if (!Array.isArray(fields)) throw new Error(`fields must be an array of unique names: ${QUERY_FIELDS.join(", ")}.`);
    const seen = new Set<string>();
    for (const field of fields as unknown[]) {
        if (typeof field !== "string" || !(QUERY_FIELDS as readonly string[]).includes(field)) throw new Error(`Unknown query field ${JSON.stringify(field)}. Supported fields: ${QUERY_FIELDS.join(", ")}.`);
        if (seen.has(field)) throw new Error(`Duplicate query field ${JSON.stringify(field)}.`);
        seen.add(field);
    }
    return fields as LocatorQueryField[];
}

interface RemoteProperty { name?: string; value?: { value?: unknown; objectId?: string }; objectId?: string }
async function getProperties(cdp: CdpSession, objectId: string, sessionId?: string): Promise<RemoteProperty[]> {
    const response = await cdp.send("Runtime.getProperties", { objectId, ownProperties: true }, sessionId);
    return response.result ?? [];
}

export async function locatorQuery(target: IAutomationTarget, locator: ElementLocator, options: LocatorQueryOptions = {}): Promise<LocatorQueryResult> {
    validateNth(options.nth);
    const fields = validateLocatorQueryFields(options.fields);
    const cdp = target.cdp(options.tabId);
    let sessionId = "ref" in locator ? getRefSessionId(cdp, locator.ref) : undefined;
    /** A selector in a same-process frame: the accessibility tree of the session does not hold it. */
    let frameId: string | undefined;
    let collectionId: string | undefined;
    let elementIds: string[] = [];
    const ownedObjectIds: string[] = [];
    try {
        let total: number;
        if ("selector" in locator) {
            ({ objectId: collectionId, sessionId, frameId } = await evaluateCandidateCollection(cdp, locator.selector, `(resolve) => {
                const { selected } = selectTargets(resolve, 'read', { nth: ${JSON.stringify(options.nth ?? null)} });
                const matches = selected.slice().sort(documentOrder);
                return { total: matches.length, elements: matches.slice(0, ${MAX_QUERY_MATCHES}) };
            }`));
            ownedObjectIds.push(collectionId);
            const properties = await getProperties(cdp, collectionId, sessionId);
            const elementsId = properties.find(property => property.name === "elements")?.value?.objectId;
            total = Number(properties.find(property => property.name === "total")?.value?.value ?? 0);
            if (elementsId) {
                ownedObjectIds.push(elementsId);
                const elements = await getProperties(cdp, elementsId, sessionId);
                elementIds = elements.filter(property => /^\d+$/.test(property.name ?? "")).sort((a, b) => Number(a.name) - Number(b.name))
                    .map(property => property.value?.objectId).filter((id): id is string => Boolean(id));
            ownedObjectIds.push(...elementIds);
            }
        } else {
            const resolvedObjectId = await resolveRef(cdp, locator.ref);
            ownedObjectIds.push(resolvedObjectId);
            total = refSelectsElement("read", options.nth) ? 1 : 0;
            if (total) {
                const normalized = await cdp.send("Runtime.callFunctionOn", {
                    objectId: resolvedObjectId,
                    functionDeclaration: "function() { return this.nodeType === 1 ? this : this.parentElement; }",
                    returnByValue: false,
                }, sessionId);
                if (normalized.exceptionDetails) throw new Error(cdpExceptionMessage(normalized.exceptionDetails, "Could not resolve ref element."));
                const elementId = normalized.result?.objectId;
                if (!elementId) throw new Error("The ref does not resolve to an element.");
                ownedObjectIds.push(elementId);
                elementIds = [elementId];
            }
        }

        const data = elementIds.length ? await cdp.send("Runtime.callFunctionOn", {
            objectId: "" + ("selector" in locator ? await (async () => {
                if (!collectionId) throw new Error("Could not retain the locator candidate collection.");
                const props = await getProperties(cdp, collectionId, sessionId);
                return props.find(property => property.name === "elements")?.value?.objectId ?? "";
            })() : elementIds[0]),
            functionDeclaration: `function(fields) {
                const elements = Array.isArray(this) ? this : [this];
                ${VISIBLE_FN}
                ${STATE_FN}
                ${FRAME_PLACE_SOURCE}
                const rows = elements.map(el => {
                    if (!el?.isConnected) throw new Error('A locator match detached during capture.');
                    const row={};
                    for(const field of fields) {
                        if(field==='text') row.text=(el instanceof HTMLElement ? el.innerText.trim() : '').slice(0,1000);
                        else if(field==='visible') row.visible=visible(el);
                        else if(field==='enabled') row.enabled=enabledState(el);
                        else if(field==='checked') {
                            try { row.checked=checkedState(el); }
                            catch { row.checked=null; }
                        }
                        else if(field==='tag') row.tag=el.localName.toLowerCase();
                        else if(field==='value') row.value=('value' in el && typeof el.value==='string') ? el.value : null;
                        else if(field==='attributes') {
                            const attrs=Object.create(null);
                            for(const attr of Array.from(el.attributes).slice(0,50)) attrs[attr.name]=attr.value.slice(0,1000);
                            row.attributes=attrs;
                        }
                    }
                    return row;
                });
                return { depth, rows };
            }`,
            arguments: [{ value: fields }], awaitPromise: true, returnByValue: true,
        }, sessionId) : { result: { value: undefined } };
        if (data.exceptionDetails) throw new Error(cdpExceptionMessage(data.exceptionDetails, "Could not read locator matches."));
        const { rows: matches = [], depth = 0 } = (data.result?.value ?? {}) as { rows?: Array<Record<string, unknown>>; depth?: number };
        const needsRefs = fields.includes("ref") || fields.includes("role") || fields.includes("name");
        const backendIds: number[] = [];
        if (needsRefs) {
            for (const objectId of elementIds) {
                const described = await cdp.send("DOM.describeNode", { objectId }, sessionId);
                const backendNodeId = described.node?.backendNodeId;
                if (!Number.isSafeInteger(backendNodeId) || backendNodeId <= 0) throw new Error("Could not create a stable element ref for a locator match.");
                backendIds.push(backendNodeId);
            }
        }
        let axByBackendId = new Map<number, { role: string | null; name: string | null }>();
        if (fields.includes("role") || fields.includes("name")) {
            // A ref does not say its frame, so the node of an element in a frame is asked by itself.
            const single = "ref" in locator && depth > target.automationCapabilities.rootFrameDepth;
            const trees = single
                ? await Promise.all(backendIds.map(backendNodeId => cdp.send("Accessibility.getPartialAXTree", { backendNodeId, fetchRelatives: false }, sessionId)))
                : [await cdp.send("Accessibility.getFullAXTree", frameId ? { frameId } : {}, sessionId)];
            const nodes: Array<{ backendDOMNodeId?: number; ignored?: boolean; role?: { value?: unknown }; name?: { value?: unknown } }> = trees.flatMap(tree => tree.nodes ?? []);
            axByBackendId = new Map(nodes.filter(node => node.backendDOMNodeId && !node.ignored)
                .map(node => [node.backendDOMNodeId as number, {
                    role: node.role?.value == null ? null : String(node.role.value), name: node.name?.value == null ? null : String(node.name.value),
                }]));
        }
        // The prefix of a ref names a session, as in a snapshot.
        const prefix = sessionId ? `f${frameNumber(cdp.registrationKey, sessionId)}-` : "";
        matches.forEach((row, index) => {
            const backendId = backendIds[index];
            if (fields.includes("ref")) row.ref = "ref" in locator ? locator.ref : backendId ? `${prefix}e${backendId}` : null;
            if (fields.includes("role") || fields.includes("name")) {
                const ax = backendId ? axByBackendId.get(backendId) : undefined;
                if (fields.includes("role")) row.role = ax?.role ?? null;
                if (fields.includes("name")) row.name = ax?.name ?? null;
            }
        });
        // Rows come back by value, and Chromium sorts object keys when copying them out of the
        // page; rebuild each row in the requested field order.
        const ordered = matches.map(row => Object.fromEntries(fields.map(field => [field, row[field]])));
        return { matches: ordered, truncated: total > MAX_QUERY_MATCHES };
    } finally {
        for (let index = 0; index < ownedObjectIds.length; index += 8) {
            await Promise.allSettled(ownedObjectIds.slice(index, index + 8).map(objectId => cdp.send("Runtime.releaseObject", { objectId }, sessionId)));
        }
    }
}
