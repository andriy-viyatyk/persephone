import { cdpExceptionMessage, type CdpSession } from "./CdpSession";
import { resolveCandidatesSource, selectorPreflightSource } from "./page-scripts";
import { isFrameSessionGone, isLostNodeError } from "./context-loss";
import { findFrameChain, type IFrameHop } from "./frame-geometry";
import { enterFrames, refScope, releaseScope, type IFrameScope, type IFrameStep } from "./frame-scope";
import { parseRef, resolveRef } from "./ref";
import { answerFromDrawnPage } from "./render-lease";
import { AUTOMATION_TIMEOUTS } from "../../shared/automation-timeouts";
import { FRAME_STEP_PATTERN, refSelectorHint } from "../../shared/locator-grammar";
import { errMessage } from "../../shared/utils";

interface AXProperty {
    name: string;
    value?: { value?: unknown };
}

interface AXQueryNode {
    backendDOMNodeId?: number;
    ignored?: boolean;
    role?: { value?: unknown };
    name?: { value?: unknown };
    properties?: AXProperty[];
}

interface AXFact {
    role: string;
    name: string;
    ignored: boolean;
    properties: Array<{ name: string; value: unknown }>;
}

interface SelectorHostFacts {
    roles: string[];
    refs: string[];
    frames: IFrameStep[];
    /** The chain after the last `frame=` step. */
    rest: string;
}

const CDP_CONCURRENCY = 8;

/** A remote object that a selector body returned, in its CDP session. The caller releases it there. */
export interface IFoundElement {
    objectId: string;
    sessionId?: string;
    /** Set when the selector ran in a same-process frame: its frame id. */
    frameId?: string;
}

interface IExecution {
    value?: unknown;
    objectId?: string;
    /** Where the body ran, when a `frame=` step or a `ref=` scope led into a frame. */
    sessionId?: string;
    frameId?: string;
    missing?: string;
    chain?: IFrameHop[];
}

interface IRequest {
    cdp: CdpSession;
    body: string;
    returnByValue: boolean;
    /** Also answer the frames around the document where the body ran. */
    withChain?: boolean;
}

/**
 * CDP refuses an object of another frame as an argument of a call in the main document: the ref is of an element in a
 * frame, and the chain is run again in its document.
 */
const OTHER_DOCUMENT_ARGUMENT = "same JavaScript world";

/** Evaluate a repository-authored body with the page's shared selector resolver. */
export async function evaluateWithCandidates<T>(cdp: CdpSession, selector: string, body: string): Promise<T> {
    const result = await executeWithCandidates(selector, { cdp, body, returnByValue: true });
    return result.value as T;
}

/**
 * The same for a caller that needs to know where the body ran: the session of the document, why a `frame=` step found
 * no frame (the body then ran with no candidates) and, with `withChain`, the frames around the document.
 */
export async function evaluateScoped<T>(
    cdp: CdpSession, selector: string, body: string, { withChain = false } = {},
): Promise<{ value: T; sessionId?: string; missing?: string; chain: IFrameHop[] }> {
    const { value, sessionId, missing, chain = [] } = await executeWithCandidates(selector, { cdp, body, returnByValue: true, withChain });
    return { value: value as T, sessionId, missing, chain };
}

/** Evaluate a repository-authored body that returns one element and keep its remote object ID. */
export async function evaluateCandidateObject(cdp: CdpSession, selector: string, body: string): Promise<IFoundElement> {
    const { objectId, sessionId, frameId } = await executeWithCandidates(selector, { cdp, body, returnByValue: false });
    if (!objectId) throw new Error("Selector evaluation did not return an element.");
    return { objectId, sessionId, frameId };
}

/** Evaluate a repository-authored body that returns a remote collection of candidate elements. */
export async function evaluateCandidateCollection(cdp: CdpSession, selector: string, body: string): Promise<IFoundElement> {
    const { objectId, sessionId, frameId } = await executeWithCandidates(selector, { cdp, body, returnByValue: false });
    if (!objectId) throw new Error("Selector evaluation did not return a candidate collection.");
    return { objectId, sessionId, frameId };
}

/** A ref written as a selector is often not valid CSS either: answer it with the ref form. */
async function executeWithCandidates(selector: string, request: IRequest): Promise<IExecution> {
    try {
        return await runSelector(selector, request);
    } catch (error: unknown) {
        const hint = refSelectorHint(selector);
        if (hint && errMessage(error).includes("is not a valid selector")) throw new Error(hint, { cause: error });
        throw error;
    }
}

async function runSelector(selector: string, request: IRequest): Promise<IExecution> {
    const { cdp, body, returnByValue } = request;
    if (!selector.includes("role=") && !selector.includes("ref=") && !FRAME_STEP_PATTERN.test(selector)) {
        return evaluateNormally(cdp, makeEvaluationExpression(selector, body), returnByValue);
    }

    const facts = await selectorFacts(cdp, selector);
    if (facts.frames.length) return runInFrames(request, facts);
    if (!facts.roles.length && !facts.refs.length) return evaluateNormally(cdp, makeEvaluationExpression(selector, body), returnByValue);
    // A ref of another session: its document is the scope of the chain. A main-session ref is asked in the page.
    const framed = facts.refs.find(ref => parseRef(ref).frameIndex !== null);
    if (!framed) {
        try {
            return await runInDocument(selector, request, facts, undefined);
        } catch (error: unknown) {
            if (!facts.refs.length || !errMessage(error).includes(OTHER_DOCUMENT_ARGUMENT)) throw error;
        }
    }
    const scope = await refScope(cdp, facts.refs[0]);
    return runInScope(selector, request, facts, scope);
}

async function selectorFacts(cdp: CdpSession, selector: string): Promise<SelectorHostFacts> {
    return await cdp.evaluate(selectorPreflightSource().replace("__SELECTOR__", JSON.stringify(selector))) as SelectorHostFacts;
}

/** Enter the `frame=` steps, then run the rest of the chain in the document of the last frame. */
async function runInFrames(request: IRequest, facts: SelectorHostFacts): Promise<IExecution> {
    const { cdp } = request;
    const find = async (selector: string, body: string, scope: IFrameScope | undefined) => {
        const step = { cdp, body, returnByValue: false };
        if (!scope) return runSelector(selector, step);
        return { ...await runInDocument(selector, step, await selectorFacts(cdp, selector), scope), sessionId: scope.sessionId };
    };
    const { scope, missing } = await enterFrames(cdp, facts.frames, find);
    if (!scope) return runWithoutFrame(facts.rest, request, missing as string);
    try {
        return await runInScope(facts.rest, request, facts, scope);
    } catch (error: unknown) {
        // A frame of another process closed under the command: the next attempt enters it again.
        if (!isFrameSessionGone(error)) throw error;
        return runWithoutFrame(facts.rest, request, `No frame matches ${JSON.stringify(facts.frames[facts.frames.length - 1].text)}.`);
    }
}

/** The body with no candidates: a count is 0, a wait for absence is met, and a failure says why. */
async function runWithoutFrame(selector: string, { cdp, body, returnByValue }: IRequest, missing: string): Promise<IExecution> {
    const expression = `(() => {
        ${resolveCandidatesSource()}
        const selector = ${JSON.stringify(selector)};
        const resolve = () => [];
        return (${body})(resolve);
    })()`;
    const result = await cdp.send("Runtime.evaluate", { expression, returnByValue, awaitPromise: true });
    if (result.exceptionDetails) {
        await releaseThrown(cdp, result.exceptionDetails, undefined);
        throw new Error(`${cdpExceptionMessage(result.exceptionDetails, "Evaluation failed")} ${missing}`);
    }
    return { value: result.result?.value, objectId: result.result?.objectId, missing };
}

async function releaseThrown(cdp: CdpSession, details: { exception?: { objectId?: string } }, sessionId: string | undefined): Promise<void> {
    const objectId = details.exception?.objectId;
    if (objectId) await cdp.send("Runtime.releaseObject", { objectId }, sessionId).catch((): undefined => undefined);
}

/** Run in the document of a frame and release it, after reading the frames around it when they are wanted. */
async function runInScope(selector: string, request: IRequest, facts: SelectorHostFacts, scope: IFrameScope): Promise<IExecution> {
    const { cdp } = request;
    try {
        const result = await runInDocument(selector, request, facts, scope);
        const chain = request.withChain ? await findFrameChain(cdp, scope.sessionId, scope.documentObjectId) : undefined;
        return { ...result, sessionId: scope.sessionId, frameId: scope.frameId, chain };
    } finally {
        await releaseScope(cdp, scope);
    }
}

/** Run the chain in one document: the main one, or that of `scope`. `role=` and `ref=` are asked of the host first. */
async function runInDocument(
    selector: string,
    { cdp, body, returnByValue }: IRequest,
    hostFacts: SelectorHostFacts,
    scope: IFrameScope | undefined,
): Promise<IExecution> {
    const sessionId = scope?.sessionId;
    let documentObjectId: string | undefined;
    const elementObjectIds: string[] = [];
    const refObjectIds: string[] = [];
    try {
        await cdp.send("DOM.getDocument", { depth: 0 }, sessionId);
        if (!scope) {
            const documentResult = await cdp.send("Runtime.evaluate", {
                expression: "document",
                returnByValue: false,
                awaitPromise: true,
            });
            if (documentResult.exceptionDetails) {
                throw new Error(cdpExceptionMessage(documentResult.exceptionDetails, "Could not acquire document object."));
            }
            documentObjectId = documentResult.result?.objectId;
            if (!documentObjectId) throw new Error("Could not acquire document object.");
        }
        const rootObjectId = scope?.documentObjectId ?? documentObjectId;

        const uniqueRoles = selector.includes("role=") ? [...new Set(hostFacts.roles)] : [];
        const nodesByBackendId = new Map<number, AXQueryNode>();
        for (const node of await queryRoles(cdp, uniqueRoles, rootObjectId as string, scope, selector)) {
            if (node.backendDOMNodeId !== undefined && !nodesByBackendId.has(node.backendDOMNodeId)) {
                nodesByBackendId.set(node.backendDOMNodeId, node);
            }
        }
        const nodes = [...nodesByBackendId.entries()];
        const resolved = await mapBounded(nodes, CDP_CONCURRENCY, async ([backendDOMNodeId, node]) => {
            let result;
            try {
                result = await cdp.send("DOM.resolveNode", { backendNodeId: backendDOMNodeId }, sessionId);
            } catch (error: unknown) {
                if (isLostNodeError(error)) return undefined; // removed since queryAXTree answered
                throw error;
            }
            const objectId = result.object?.objectId;
            if (!objectId) throw new Error("Could not resolve an accessibility node to a DOM object.");
            elementObjectIds.push(objectId);
            return {
                objectId,
                fact: {
                    role: String(node.role?.value ?? ""),
                    name: String(node.name?.value ?? ""),
                    ignored: node.ignored === true,
                    properties: (node.properties || []).map(property => ({
                        name: property.name,
                        value: property.value?.value,
                    })),
                } satisfies AXFact,
            };
        });
        const found = resolved.flatMap(item => item ? [item] : []);
        const inputObjectIds = found.map(item => item.objectId);
        const facts = found.map(item => item.fact);
        const refNames = selector.includes("ref=") ? [...new Set(hostFacts.refs)] : [];
        const refIds: string[] = [];
        for (const ref of refNames) {
            const objectId = await resolveRef(cdp, ref);
            refObjectIds.push(objectId);
            refIds.push(objectId);
        }
        const call = await cdp.send("Runtime.callFunctionOn", {
            objectId: rootObjectId,
            functionDeclaration: makeResolverFunction(selector, body, inputObjectIds.length, refNames),
            arguments: [
                ...inputObjectIds.map(objectId => ({ objectId })),
                { value: facts },
                ...refIds.map(objectId => ({ objectId })),
            ],
            awaitPromise: true,
            returnByValue,
        }, sessionId);
        if (call.exceptionDetails) {
            // A wait polls this: in a frame the thrown object is released (the main-document path sends what it did).
            if (scope) await releaseThrown(cdp, call.exceptionDetails, sessionId);
            throw new Error(cdpExceptionMessage(call.exceptionDetails, "Evaluation failed"));
        }
        return { value: call.result?.value, objectId: call.result?.objectId };
    } finally {
        if (documentObjectId) await cdp.send("Runtime.releaseObject", { objectId: documentObjectId }).catch((): undefined => undefined);
        await settleReleases(cdp, elementObjectIds, sessionId);
        await settleReleases(cdp, refObjectIds, sessionId);
    }
}

/**
 * The accessibility nodes of the wanted roles in one document. `queryAXTree` gets no answer for a frame that is not
 * drawn (one scrolled out of view), so a frame's tree is read whole; only `include-hidden` needs the query there.
 */
async function queryRoles(
    cdp: CdpSession, roles: string[], rootObjectId: string, scope: IFrameScope | undefined, selector: string,
): Promise<AXQueryNode[]> {
    const drawn = <T>(command: Promise<T>) => answerFromDrawnPage(command, AUTOMATION_TIMEOUTS.wait.defaultMs, "the role= query");
    if (scope && roles.length && !selector.includes("include-hidden")) {
        const tree = await drawn(cdp.send("Accessibility.getFullAXTree", scope.frameId ? { frameId: scope.frameId } : {}, scope.sessionId));
        return ((tree.nodes || []) as AXQueryNode[]).filter(node => roles.includes(String(node.role?.value)));
    }
    const results = await mapBounded(roles, CDP_CONCURRENCY, role => drawn(cdp.send("Accessibility.queryAXTree", {
        objectId: rootObjectId,
        role,
    }, scope?.sessionId)));
    return results.flatMap(result => (result.nodes || []) as AXQueryNode[]);
}

async function evaluateNormally(
    cdp: CdpSession,
    expression: string,
    returnByValue: boolean,
): Promise<{ value?: unknown; objectId?: string }> {
    if (returnByValue) return { value: await cdp.evaluate(expression) };
    const result = await cdp.send("Runtime.evaluate", { expression, returnByValue: false, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(cdpExceptionMessage(result.exceptionDetails, "Evaluation failed"));
    return { value: result.result?.value, objectId: result.result?.objectId };
}

function makeEvaluationExpression(selector: string, body: string): string {
    return `(() => {
        ${resolveCandidatesSource()}
        const selector = ${JSON.stringify(selector)};
        const resolve = (mode, options = {}) => resolveCandidates(selector, mode, options);
        return (${body})(resolve);
    })()`;
}

function makeResolverFunction(selector: string, body: string, elementCount: number, refNames: string[]): string {
    return `function(...args) {
        ${resolveCandidatesSource()}
        const selector = ${JSON.stringify(selector)};
        const elements = args.slice(0, ${elementCount});
        const facts = args[${elementCount}].map((fact, index) => ({ ...fact, element: elements[index] }))
            .filter(fact => fact.element instanceof Element && fact.element.isConnected && fact.element.ownerDocument === document);
        const refObjects = args.slice(${elementCount + 1});
        const refs = Object.create(null);
        ${JSON.stringify(refNames)}.forEach((name, index) => {
            const object = refObjects[index];
            const element = object?.nodeType === 1 ? object : object?.parentElement;
            if (!element || !element.isConnected) throw new Error('Ref "' + name + '" is stale — the element is no longer in the DOM. Re-take the snapshot.');
            if (element.ownerDocument !== document) throw new Error('Ref "' + name + '" belongs to a different document than the selected main frame.');
            refs[name] = element;
        });
        const resolve = (mode, options = {}) => resolveCandidates(selector, mode, { ...options, refs }, facts);
        return (${body})(resolve);
    }`;
}

async function settleReleases(cdp: CdpSession, objectIds: string[], sessionId: string | undefined): Promise<void> {
    await mapBounded(objectIds, CDP_CONCURRENCY, async objectId => {
        await cdp.send("Runtime.releaseObject", { objectId }, sessionId);
    }).then((): void => undefined, (): void => undefined);
}

async function mapBounded<T, R>(values: T[], concurrency: number, operation: (value: T) => Promise<R>): Promise<R[]> {
    const results = new Array<R>(values.length);
    const failures: unknown[] = [];
    let next = 0;
    const workers = Array.from({ length: Math.min(concurrency, values.length) }, async () => {
        while (true) {
            const index = next++;
            if (index >= values.length) return;
            try { results[index] = await operation(values[index]); }
            catch (error: unknown) { failures.push(error); }
        }
    });
    await Promise.allSettled(workers);
    if (failures.length) throw failures[0];
    return results;
}
