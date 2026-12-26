/** Shared snippets evaluated inside the inspected page. Keep this module independent of callers. */
export { VISIBLE_FN } from "../../shared/automation-page-primitives";
import { VISIBLE_FN } from "../../shared/automation-page-primitives";
import {
    CSS_ENGINE_NAME, FRAME_STEP_NAME, LOCATOR_ENGINE_NAMES, NTH_INTEGER_SOURCE, REF_ENGINE_NAME, REGEX_INVALID_FLAG_SOURCE,
    ROLE_ATTRIBUTES, ROLE_NAME_SOURCE,
} from "../../shared/locator-grammar";
import { COMPOSED_TREE_SOURCE } from "./composed-tree";

/** (el) => string. Event targets can be `document` / `window`, hence the nodeType guard. */
export const DESCRIBE_ELEMENT_SOURCE = `el => {
    if (!el || el.nodeType !== 1) return 'unknown element';
    const id = el.id ? '#' + el.id : '';
    const classes = typeof el.className === 'string' && el.className.trim()
        ? '.' + el.className.trim().split(/\\s+/).slice(0, 3).join('.') : '';
    const label = el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent?.trim().slice(0, 60);
    return '<' + el.localName + id + classes + '>' + (label ? ' ' + JSON.stringify(label) : '');
}`;

/** (el) => number: the Nth distinct node the automation saw in this window (page-global state). */
export const NODE_IDENTITY_SOURCE = `el => {
    const key = Symbol.for('persephone.automation.node-identities');
    let state = window[key];
    if (!state) { state = { ids: new WeakMap(), next: 1 }; window[key] = state; }
    if (!state.ids.has(el)) state.ids.set(el, state.next++);
    return state.ids.get(el);
}`;

/** `<input>` types that take typed text, and those that get a validated value assigned instead. */
export const TEXT_INPUT_TYPES = ["text", "search", "email", "url", "tel", "password", "number"];
export const NATIVE_INPUT_TYPES = ["date", "time", "datetime-local", "month", "week", "color", "range"];

export interface FieldKind { kind: "text" | "native" | "contenteditable"; type: string }

/** Page code `(el) => FieldKind`: how `type` fills the element. Throws for one that can never take text. */
export const FIELD_KIND_SOURCE = `el => {
    const tag = el.localName, type = (el.type || '').toLowerCase();
    if (tag === 'input' && type === 'file') throw new Error('ACTIONABILITY_FATAL: Cannot type into a file input; use setInputFiles.');
    if (tag === 'input' && ${JSON.stringify(NATIVE_INPUT_TYPES)}.includes(type)) return { kind: 'native', type };
    if (tag === 'textarea' || (tag === 'input' && ${JSON.stringify(TEXT_INPUT_TYPES)}.includes(type || 'text'))) return { kind: 'text', type };
    if (el.isContentEditable || el.getAttribute('contenteditable') === 'true') return { kind: 'contenteditable', type };
    const label = (el.getAttribute('aria-label') || el.labels?.[0]?.innerText || el.closest('label')?.innerText || '').trim();
    const role = el.getAttribute('role');
    const context = [el.id ? '#' + el.id : '', role ? 'role=' + role : '', label ? 'label=' + JSON.stringify(label) : ''].filter(Boolean).join(', ');
    throw new Error('ACTIONABILITY_FATAL: Cannot type into non-editable <' + tag + '>' + (context ? ' (' + context + ')' : '') + '.');
}`;

/** (el, x, y) => { hit, reaches }. Pure DOM; no outer references. */
export const HIT_TEST_SOURCE = `(el, x, y) => {
    let hit = document.elementFromPoint(x, y);
    /* A Persephone tooltip left open by the previous action is not an obstruction. Make it
       click-through and leave it so, or the trusted click itself would land on it; it
       closes on its own once the pointer leaves its trigger. */
    const tooltip = hit?.closest('[data-type="tooltip"]');
    if (tooltip) {
        tooltip.style.pointerEvents = 'none';
        hit = document.elementFromPoint(x, y);
    }
    while (hit?.shadowRoot?.elementFromPoint) {
        const inner = hit.shadowRoot.elementFromPoint(x, y);
        if (!inner || inner === hit) break;
        hit = inner;
    }
    /* Up from what was hit: the slot that shows a node, else its parent or the host of its root. */
    let reaches = false;
    for (let node = hit; node && !reaches; node = node.assignedSlot
        ?? (node.parentNode instanceof ShadowRoot ? node.parentNode.host : node.parentNode)) reaches = node === el;
    /* The hit test does not enter a closed root, so its host counts for an element inside it. */
    for (let root = el.getRootNode(); !reaches && root instanceof ShadowRoot; root = root.host.getRootNode()) {
        if (root.host.shadowRoot !== root) reaches = root.host === hit || root.host.contains(hit);
    }
    return { hit, reaches };
}`;

/** Page code `(el, x, y, hit, describe)`: why the point of `el` hit `hit` instead. Scrolls a clipped element into view. */
export const MISS_REASON_SOURCE = `(el, x, y, hit, describe) => {
    /* Hit an ancestor: a scrolling ancestor clips the element although it is inside the window (the window-only
       check of the caller did not scroll). Scroll it into view; the retry re-checks. */
    if (hit && hit.contains(el)) el.scrollIntoView({ block: 'center', inline: 'center' });
    let ancestor = el.parentNode;
    while (ancestor) {
        const container = ancestor instanceof ShadowRoot ? ancestor.host : ancestor;
        if (container instanceof Element) {
            const style = getComputedStyle(container);
            const rect = container.getBoundingClientRect();
            /* The overflow of html and body applies to the window, not to their own boxes: a body
               with only positioned content is 0 px high and clips nothing. */
            const doc = container.ownerDocument;
            const isRoot = container === doc.body || container === doc.documentElement;
            const left = isRoot ? 0 : rect.left + container.clientLeft;
            const top = isRoot ? 0 : rect.top + container.clientTop;
            const right = isRoot ? innerWidth : left + container.clientWidth;
            const bottom = isRoot ? innerHeight : top + container.clientHeight;
            const clipsX = style.overflowX !== 'visible' && (x < left || x > right);
            const clipsY = style.overflowY !== 'visible' && (y < top || y > bottom);
            if (clipsX || clipsY) return 'Element is clipped by ' + describe(container) + '.';
        }
        ancestor = container instanceof Element ? container.parentNode : null;
    }
    return 'Element does not receive pointer events; covered by ' + describe(hit) + '.';
}`;

/** Parser and engine resolver shared by preflight and all selector consumers. */
function selectorParserSource(): string {
    return String.raw`function parseSelector(selector) {
        if (typeof selector !== 'string' || !selector.trim()) throw new Error('Selector cannot be empty.');
        const rawSteps = [];
        let start = 0, quote = '', escaped = false, regex = false, regexClass = false, square = 0, round = 0;
        for (let index = 0; index < selector.length; index++) {
            const char = selector[index];
            if (escaped) { escaped = false; continue; }
            if (char === '\\') { escaped = true; continue; }
            if (regex) { if (char === '[') regexClass = true; else if (char === ']') regexClass = false; else if (char === '/' && !regexClass) regex = false; continue; }
            if (quote) { if (char === quote) quote = ''; continue; }
            if (char === '"' || char === "'") { quote = char; continue; }
            if (char === '/' && square > 0 && /=\s*$/.test(selector.slice(start, index))) { regex = true; continue; }
            if (char === '[') square++;
            else if (char === ']') { if (--square < 0) throw new Error('Malformed selector string: unexpected ].'); }
            else if (char === '(') round++;
            else if (char === ')') { if (--round < 0) throw new Error('Malformed selector string: unexpected ).'); }
            else if (char === '>' && selector[index + 1] === '>' && square === 0 && round === 0) {
                rawSteps.push(selector.slice(start, index)); start = index + 2; index++;
            }
        }
        if (escaped || quote || regex || square !== 0 || round !== 0) throw new Error('Malformed selector string: unclosed quote, bracket, parenthesis, or regex.');
        rawSteps.push(selector.slice(start));
        const steps = rawSteps.map((raw, index) => parseStep(raw.trim(), index));
        if (steps.some((step, index) => index !== 0 && (step.engine === 'ref' || step.value?.startsWith?.('ref=')))) throw new Error('ref= is scope-independent and must be the first selector step.');
        return steps;
    }
    function parseStep(source, index) {
        if (!source) throw new Error('Selector chain contains an empty step.');
        if (source.startsWith(${JSON.stringify(FRAME_STEP_NAME + "=")})) {
            const value = source.slice(${FRAME_STEP_NAME.length + 1}).trim();
            if (!value) throw new Error('frame= needs a step that finds the iframe, e.g. frame=#pay or frame=title="Payment".');
            if (value.startsWith('nth=') || value.startsWith(${JSON.stringify(FRAME_STEP_NAME + "=")})) throw new Error('frame=' + value + ' finds no iframe. nth= goes after it: frame=iframe >> nth=1.');
            parseStep(value, 0);
            return { engine: 'frame', value, raw: source };
        }
        const nth = /^nth=(.*)$/.exec(source);
        if (nth) {
            if (index === 0) throw new Error('nth= requires a preceding selector step.');
            if (!/${NTH_INTEGER_SOURCE}/.test(nth[1])) throw new Error('nth= must be a signed safe integer.');
            const value = Number(nth[1]);
            if (!Number.isSafeInteger(value)) throw new Error('nth= must be a signed safe integer.');
            return { engine: 'nth', value };
        }
        if (source.startsWith('nth=')) throw new Error('Malformed nth= step; expected nth=<signed integer>.');
        const engines = ${JSON.stringify([...LOCATOR_ENGINE_NAMES, REF_ENGINE_NAME, CSS_ENGINE_NAME].map(name => name + "="))};
        const engine = engines.find(prefix => source.startsWith(prefix));
        if (engine === 'ref=' && !source.slice(engine.length)) throw new Error('ref= requires a ref value.');
        let value = engine ? source.slice(engine.length) : source;
        if (engine === ${JSON.stringify(CSS_ENGINE_NAME + "=")}) {
            value = value.trim();
            if (!value) throw new Error('css= requires a CSS selector.');
        }
        const step = { engine: engine ? engine.slice(0, -1) : 'css', source: value, raw: source };
        if (step.engine === 'css') Object.assign(step, parseCssSuffixes(step.source));
        return step;
    }
    function parseCssSuffixes(source) {
        let quote = '', escaped = false, square = 0, round = 0, suffixStart = -1;
        for (let index = 0; index < source.length; index++) {
            const char = source[index];
            if (escaped) { escaped = false; continue; }
            if (char === '\\') { escaped = true; continue; }
            if (quote) { if (char === quote) quote = ''; continue; }
            if (char === '"' || char === "'") { quote = char; continue; }
            if (char === '[') square++;
            else if (char === ']') square--;
            else if (char === '(') {
                if (square === 0 && (source.startsWith(':has-text(', index) || source.startsWith(':visible(', index))) {
                    const pseudo = source.startsWith(':has-text(', index) ? ':has-text' : ':visible';
                    throw new Error(pseudo + ' must be a CSS-step suffix with a valid argument.');
                }
                round++;
            } else if (char === ')') round--;
            if (square === 0 && !quote && (source.startsWith(':has-text(', index) || /^:visible(?![\w-])/.test(source.slice(index)))) {
                const pseudo = source.startsWith(':has-text(', index) ? ':has-text' : ':visible';
                if (round > 0) throw new Error(pseudo + ' must be a CSS-step suffix, outside :is(...) and other functions.');
                suffixStart = index; break;
            }
        }
        if (suffixStart < 0) return { css: source, filters: [], sameElement: false };
        const css = source.slice(0, suffixStart).trim();
        const filters = [];
        let index = suffixStart;
        while (index < source.length) {
            if (source.startsWith(':visible', index)) { filters.push({ type: 'visible' }); index += 8; continue; }
            if (source.startsWith(':has-text(', index)) {
                const start = index + 10; let end = start, quoted = false, slash = false;
                for (; end < source.length; end++) {
                    const char = source[end];
                    if (slash) { slash = false; continue; }
                    if (char === '\\') { slash = true; continue; }
                    if (char === '"') quoted = !quoted;
                    else if (char === ')' && !quoted) break;
                }
                if (end >= source.length) throw new Error(':has-text requires a JSON double-quoted string.');
                let value;
                try { value = JSON.parse(source.slice(start, end).trim()); } catch { throw new Error(':has-text requires a JSON double-quoted string.'); }
                if (typeof value !== 'string') throw new Error(':has-text requires a JSON double-quoted string.');
                filters.push({ type: 'has-text', value }); index = end + 1; continue;
            }
            const unsupported = /:(has-text|visible)\b/.exec(source.slice(index));
            const pseudo = unsupported?.[1] || filters[filters.length - 1]?.type;
            if (pseudo) throw new Error(':' + pseudo + ' must be a CSS-step suffix, after the complete CSS selector.');
            throw new Error('Only :has-text("...") and :visible are supported as CSS-step suffixes.');
        }
        const sameElement = css === ':scope';
        if (/[>+~,]\s*$/.test(css)) {
            const pseudo = filters[filters.length - 1]?.type;
            throw new Error(':' + (pseudo || 'visible') + ' must be a CSS-step suffix after a complete CSS selector.');
        }
        if (!css && source.slice(0, suffixStart).trim() !== ':scope') throw new Error('CSS suffix filters require a CSS selector before the suffix.');
        return { css: css || '*', filters, sameElement };
    }
    function parseValue(source, allowRegex = true) {
        const value = source.trim();
        if (allowRegex && value.startsWith('/')) {
            let escaped = false, inClass = false, end = -1;
            for (let index = 1; index < value.length; index++) {
                const char = value[index];
                if (escaped) { escaped = false; continue; }
                if (char === '\\') { escaped = true; continue; }
                if (char === '[') inClass = true; else if (char === ']') inClass = false;
                else if (char === '/' && !inClass) { end = index; break; }
            }
            if (end < 0) throw new Error('Malformed regular expression selector.');
            const flags = value.slice(end + 1);
            if (/${REGEX_INVALID_FLAG_SOURCE}/.test(flags) || new Set(flags).size !== flags.length) throw new Error('Invalid regular expression flags.');
            try { return { kind: 'regex', value: new RegExp(value.slice(1, end), flags) }; }
            catch { throw new Error('Invalid regular expression selector.'); }
        }
        if (value.startsWith('"')) {
            let end = -1, escaped = false;
            for (let index = 1; index < value.length; index++) {
                if (escaped) { escaped = false; continue; }
                if (value[index] === '\\') { escaped = true; continue; }
                if (value[index] === '"') { end = index; break; }
            }
            if (end < 0) throw new Error('Malformed quoted selector value.');
            let decoded;
            try { decoded = JSON.parse(value.slice(0, end + 1)); } catch { throw new Error('Malformed quoted selector value.'); }
            const suffix = value.slice(end + 1).trim();
            if (suffix && suffix !== 's' && suffix !== 'i') throw new Error('Unsupported selector value flag.');
            return { kind: suffix === 's' ? 'exact' : 'substring', value: decoded, sensitive: suffix === 's' };
        }
        if (!value) throw new Error('Selector value cannot be empty.');
        return { kind: 'substring', value, sensitive: false };
    }
    function normalize(value) { return String(value ?? '').replace(/\s+/g, ' ').trim(); }
    function matchesValue(actual, matcher) {
        const value = normalize(actual), wanted = normalize(matcher.value);
        if (matcher.kind === 'regex') { matcher.value.lastIndex = 0; return matcher.value.test(value); }
        if (matcher.kind === 'exact') return value === wanted;
        return matcher.sensitive ? value.includes(wanted) : value.toLocaleLowerCase().includes(wanted.toLocaleLowerCase());
    }
    function parseRole(source) {
        const match = /^(${ROLE_NAME_SOURCE})\s*(.*)$/.exec(source.trim());
        if (!match) throw new Error('Malformed role selector.');
        const attributes = Object.create(null), rest = match[2];
        let index = 0;
        while (index < rest.length) {
            while (/\s/.test(rest[index] || '')) index++;
            if (index === rest.length) break;
            if (rest[index] !== '[') throw new Error('Malformed role selector attribute.');
            let end = index + 1, quote = '', escaped = false, regex = false, regexClass = false;
            for (; end < rest.length; end++) {
                const char = rest[end];
                if (escaped) { escaped = false; continue; }
                if (char === '\\') { escaped = true; continue; }
                if (regex) {
                    if (char === '[') regexClass = true;
                    else if (char === ']') regexClass = false;
                    else if (char === '/' && !regexClass) regex = false;
                    continue;
                }
                if (quote) { if (char === quote) quote = ''; continue; }
                if (char === '"') { quote = char; continue; }
                if (char === '/' && /=\s*$/.test(rest.slice(index + 1, end))) { regex = true; continue; }
                if (char === ']') break;
            }
            if (end >= rest.length || quote || escaped || regex) throw new Error('Malformed role selector attribute.');
            const content = rest.slice(index + 1, end).trim();
            const attribute = /^(${ROLE_ATTRIBUTES.join("|")})(?:\s*(=|!=|~=|\^=|\$=|\*=|>|<)\s*(.*))?$/.exec(content);
            if (!attribute) throw new Error('Unknown or malformed role selector attribute: ' + content);
            const [, key, operator, raw] = attribute;
            if (Object.prototype.hasOwnProperty.call(attributes, key)) throw new Error('Duplicate role selector attribute: ' + key);
            if (operator && operator !== '=') throw new Error('Unsupported operator for role selector attribute: ' + key);
            if (key === 'name') {
                if (!operator) throw new Error('The name attribute requires a value.');
                attributes.name = parseValue(raw);
            } else if (key === 'level') {
                if (!operator || !/^[1-9]\d*$/.test(raw)) throw new Error('Role level must be a positive integer.');
                attributes.level = Number(raw);
            } else if (key === 'checked' || key === 'pressed') {
                if (!operator) attributes[key] = true;
                else if (/^(true|false|mixed)$/.test(raw)) attributes[key] = raw === 'mixed' ? 'mixed' : raw === 'true';
                else throw new Error(key + ' must be true, false, or mixed.');
            } else {
                if (!operator) attributes[key] = true;
                else if (raw === 'true' || raw === 'false') attributes[key] = raw === 'true';
                else throw new Error(key + ' must be true or false.');
            }
            index = end + 1;
        }
        return { role: match[1], attributes };
    }
    function selectorHostFacts(selector) {
        const steps = parseSelector(selector);
        /* One entry per frame= step: what finds the iframe, and which of several. */
        const frames = [];
        let chain = [];
        for (let index = 0; index < steps.length; index++) {
            const step = steps[index];
            if (step.engine !== 'frame') { chain.push(step.raw ?? 'nth=' + step.value); continue; }
            const frame = { find: chain.concat(step.value).join(' >> '), nth: null, text: step.raw };
            if (steps[index + 1]?.engine === 'nth') {
                frame.nth = steps[++index].value;
                frame.text += ' >> nth=' + frame.nth;
            }
            frames.push(frame);
            chain = [];
        }
        if (frames.length && !chain.length) {
            const last = frames[frames.length - 1].text;
            throw new Error('"' + last + '" is the last step: frame= only enters a frame. Add what to find in it (' + last + ' >> role=button), or use the iframe step without frame= for the iframe element itself.');
        }
        return { roles: steps.filter(step => step.engine === 'role').map(step => parseRole(step.source).role), refs: steps.filter(step => step.engine === 'ref').map(step => step.source), frames, rest: chain.join(' >> ') };
    }`;
}

/** Lightweight preflight used by the host to discover requested Chromium AX roles. */
export function selectorPreflightSource(): string {
    return `(() => { ${selectorParserSource()} return selectorHostFacts(${"__SELECTOR__"}); })()`;
}

/** Existing query/action selector semantics shared by all page-side locator snippets. */
export function resolveCandidatesSource(): string {
    return COMPOSED_TREE_SOURCE + String.raw`function resolveCandidates(selector, mode, options = {}, axFacts = [], scope = document) {
        ${VISIBLE_FN}
        ${selectorParserSource()}
        const rootsCache = new Map();
        /* Without an open shadow root in the document, an element of the document needs no walk of its own. */
        function roots(from) {
            let found = rootsCache.get(from);
            if (!found) {
                found = from !== document && from.getRootNode() === document && roots(document).length === 1 ? [from] : rootsBelow(from);
                rootsCache.set(from, found);
            }
            return found;
        }
        function queryAll(from, css) { return roots(from).flatMap(root => Array.from(root.querySelectorAll(css))); }
        let reader;
        function textOf(element) { return (reader ??= textReader(roots(document)))(element); }
        function labelOwnText(label) {
            const controls = 'input,select,textarea,button,meter,output,progress';
            if (!label.querySelector(controls)) return textOf(label);
            let text = '';
            function walk(node) {
                if (node.nodeType === Node.TEXT_NODE) {
                    /* A text node that a shadow root holds itself has no parent element. */
                    const visibility = getComputedStyle(node.parentElement ?? node.parentNode.host).visibility;
                    if (visibility !== 'hidden' && visibility !== 'collapse') text += node.nodeValue || '';
                    return;
                }
                if (node.nodeType !== Node.ELEMENT_NODE || node.matches(controls + ',script,style,[hidden]')) return;
                if (node.localName === 'slot' && node.assignedNodes().length) return;
                const display = getComputedStyle(node).display;
                if (display === 'none') return;
                if (node.localName === 'br') { text += ' '; return; }
                const block = /^(block|flow-root|list-item|flex|grid|table)/.test(display);
                if (block) text += ' ';
                for (const child of node.childNodes) walk(child);
                for (const child of node.shadowRoot?.childNodes ?? []) walk(child);
                if (block) text += ' ';
            }
            walk(label);
            return text;
        }
        const steps = parseSelector(selector);
        let candidates = [scope];
        let finalTextSingle = steps.length === 1 && steps[0].engine === 'text';
        for (let stepIndex = 0; stepIndex < steps.length; stepIndex++) {
            const step = steps[stepIndex];
            if (step.engine === 'nth') {
                const index = step.value < 0 ? candidates.length + step.value : step.value;
                candidates = index < 0 || index >= candidates.length ? [] : [candidates[index]];
                continue;
            }
            if (step.engine === 'frame') throw new Error('frame= is not supported here.');
            if (step.engine === 'ref') {
                candidates = options.refs?.[step.source] ? [options.refs[step.source]] : [];
                continue;
            }
            const intermediate = stepIndex < steps.length - 1;
            const prior = stepIndex === 0 ? [scope] : candidates;
            const perScope = [];
            for (const parent of prior) perScope.push(...evaluateStep(step, parent, intermediate));
            candidates = uniqueInDocumentOrder(perScope);
        }
        if (mode === 'action' && !finalTextSingle) candidates = selectActionCandidates(candidates, options);
        if (finalTextSingle && mode !== 'intermediate') candidates = selectTextCandidates(candidates, mode, options);
        return candidates;

        function evaluateStep(step, parent, intermediate) {
            let result = [];
            if (step.engine === 'css') {
                if (step.sameElement) result = [parent === document ? document.documentElement : parent];
                else {
                    if (mode === 'query') parent.querySelector(step.css);
                    result = queryCss(parent, step.css, roots(parent));
                }
                result = result.filter(element => step.filters.every(filter => {
                    if (filter.type === 'visible') return visible(element);
                    return normalize(textOf(element)).toLocaleLowerCase()
                        .includes(normalize(filter.value).toLocaleLowerCase());
                }));
            } else if (step.engine === 'text') {
                const raw = step.source.trim();
                const matcher = parseValue(raw, false);
                if (raw.startsWith('"') && !raw.endsWith('"s') && !raw.endsWith('"i')) matcher.kind = 'exact';
                const root = parent === document ? parent.body : parent;
                if (roots(root).length === 1) {
                    result = [...root.querySelectorAll('*')].filter(el => matchesValue(el.innerText || el.textContent || '', matcher));
                    result = result.filter(el => !result.some(candidate => candidate !== el && el.contains(candidate)));
                } else {
                    result = queryAll(root, '*').filter(el => matchesValue(textOf(el), matcher) && !unrendered(el));
                    const outer = new Set();
                    for (const el of result) {
                        for (let node = parentOrHost(el); node && !outer.has(node); node = parentOrHost(node)) outer.add(node);
                    }
                    result = result.filter(el => !outer.has(el));
                }
                if (!intermediate && mode !== 'intermediate') result = result.filter(el => displayed(el) || (mode === 'action' && options.force));
            } else {
                const matcher = step.engine === 'role' ? parseRole(step.source) : null;
                if (matcher && !Object.prototype.hasOwnProperty.call(matcher.attributes, 'include-hidden')) matcher.attributes['include-hidden'] = false;
                if (step.engine === 'role') {
                    result = axFacts.filter(fact => fact.element !== parent && openContains(parent, fact.element) && fact.role === matcher.role
                        && (!fact.ignored || matcher.attributes['include-hidden'] === true)
                        && roleAttributesMatch(fact, matcher.attributes)).map(fact => fact.element);
                } else if (step.engine === 'label') {
                    const wanted = parseValue(step.source);
                    const controls = queryAll(parent, 'input:not([type="hidden"]),select,textarea,button,meter,output,progress');
                    result = controls.filter(control => {
                        const labels = 'labels' in control && control.labels ? [...control.labels] : [];
                        const ids = (control.getAttribute('aria-labelledby') || '').trim().split(/\s+/).filter(Boolean);
                        const references = ids.map(id => control.getRootNode().getElementById(id)).filter(Boolean);
                        const ariaLabel = control.getAttribute('aria-label');
                        return labels.some(label => matchesValue(labelOwnText(label), wanted))
                            || references.some(node => matchesValue(textOf(node), wanted))
                            || (ariaLabel !== null && matchesValue(ariaLabel, wanted));
                    });
                } else {
                    const attribute = { placeholder: 'placeholder', testid: 'data-testid', title: 'title', alt: 'alt' }[step.engine];
                    const wanted = parseValue(step.source, false);
                    result = queryAll(parent, '*').filter(element => {
                        const actual = element.getAttribute(attribute);
                        return actual !== null && (step.engine === 'testid' ? actual === wanted.value : matchesValue(actual, wanted));
                    });
                }
            }
            return result;
        }
        function selectActionCandidates(allMatches, actionOptions) {
            const displayedMatches = allMatches.filter(displayed), sizedMatches = displayedMatches.filter(visible);
            return actionOptions.force ? allMatches : sizedMatches.length ? sizedMatches : displayedMatches;
        }
        function selectTextCandidates(allMatches, textMode, textOptions) {
            const visibleMatches = allMatches.filter(el => displayed(el) || (textMode === 'action' && textOptions.force));
            const sized = visibleMatches.filter(visible);
            const chosen = textMode === 'action' && textOptions.force ? visibleMatches : sized.length ? sized : visibleMatches;
            return chosen.sort((a, b) => {
                const ar = a.getBoundingClientRect(), br = b.getBoundingClientRect();
                const area = ar.width * ar.height - br.width * br.height;
                if (area) return area;
                const depth = el => { let value = 0; for (let node = el; node; node = parentOrHost(node)) value++; return value; };
                return depth(b) - depth(a);
            });
        }
        function uniqueInDocumentOrder(elements) {
            return [...new Set(elements)].sort(documentOrder);
        }

        function roleAttributesMatch(fact, attributes) {
            for (const [key, expected] of Object.entries(attributes)) {
                if (key === 'include-hidden') continue;
                if (key === 'name') { if (!matchesValue(fact.name || '', expected)) return false; continue; }
                const property = fact.properties?.find(item => item.name === key);
                // Chromium reports checked/pressed as "tristate" tokens ("true", "false", "mixed").
                const actual = property?.value === 'true' ? true : property?.value === 'false' ? false : property?.value;
                if (key === 'level') { if (actual !== expected) return false; continue; }
                if (key === 'disabled' || key === 'selected' || key === 'checked' || key === 'pressed') {
                    const value = actual === undefined ? false : actual;
                    if (expected === 'mixed' ? value !== 'mixed' : value !== expected) return false;
                } else if (actual === undefined || actual !== expected) return false;
            }
            return true;
        }
    }
    /** The one place that decides which matches a locator means. purpose: 'action' | 'read' | 'first'. */
    function selectTargets(resolve, purpose, options = {}) {
        // options: { nth, force, allowHidden, ambiguous }
        const nth = options.nth ?? null;
        let all = purpose === 'action' ? resolve('action', { force: options.force === true }) : resolve('query');
        if (purpose === 'action' && !all.length && options.allowHidden) {
            const hidden = resolve('query');
            if (hidden.length === 1) all = hidden;
        }
        const selected = purpose === 'first' ? all.slice(0, 1) : nth === null ? all : all[nth] ? [all[nth]] : [];
        if (options.ambiguous && selected.length > 1) throw new Error(options.ambiguous(selected.length, all));
        return { all, selected };
    }`;
}
