/**
 * The tree that selectors see: the document and every open shadow root in it. Closed roots are never entered.
 *
 * Page code, sent as text: the functions call each other and nothing outside this string. `resolveCandidatesSource()`
 * declares them next to the selector resolver. `String.raw`, so a backslash is written once.
 */
export const COMPOSED_TREE_SOURCE = String.raw`
    /* The scope and every open shadow root in it, nested ones and the scope's own too. */
    function rootsBelow(scope) {
        const roots = scope.shadowRoot ? [scope, scope.shadowRoot] : [scope];
        for (let index = 0; index < roots.length; index++) {
            const walker = document.createTreeWalker(roots[index], NodeFilter.SHOW_ELEMENT);
            for (let element = walker.nextNode(); element; element = walker.nextNode()) {
                if (element.shadowRoot) roots.push(element.shadowRoot);
            }
        }
        return roots;
    }
    /* One step up; the children of a shadow root have its host as parent. */
    function parentOrHost(node) {
        const parent = node.parentNode;
        return parent instanceof ShadowRoot ? parent.host : parent;
    }
    /* True when node is ancestor or below it, with no closed shadow root in between. */
    function openContains(ancestor, node) {
        let current = node;
        while (current && current !== ancestor) {
            if (current instanceof ShadowRoot) {
                if (current.host.shadowRoot !== current) return false;
                current = current.host;
            } else current = current.parentNode;
        }
        return current === ancestor;
    }
    /* A host, then its light children, then its shadow content. */
    function documentOrder(left, right) {
        if (left === right) return 0;
        if (left.getRootNode() !== right.getRootNode()) {
            const path = node => {
                const nodes = [];
                for (let current = node; current; current = current instanceof ShadowRoot ? current.host : current.parentNode) nodes.push(current);
                return nodes.reverse();
            };
            const a = path(left), b = path(right);
            let index = 0;
            while (index < a.length && a[index] === b[index]) index++;
            if (index === a.length) return -1;
            if (index === b.length) return 1;
            if (a[index] instanceof ShadowRoot) return 1;
            if (b[index] instanceof ShadowRoot) return -1;
            left = a[index]; right = b[index];
        }
        return left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
    }

    /* Each root is asked natively. A combinator or :scope does not cross a shadow boundary natively, so those are
       also matched here. found = the roots below parent. The result may hold an element twice. */
    function queryCss(parent, css, found) {
        /* The native query of the parent comes first: it throws for invalid CSS. */
        const result = Array.from(parent.querySelectorAll(css));
        if (found.length === 1 && (parent === document || !(parent.getRootNode() instanceof ShadowRoot))) return result;
        for (let index = 1; index < found.length; index++) {
            for (const element of found[index].querySelectorAll(css)) result.push(element);
        }
        const complexes = parseCombinators(css);
        if (!complexes) return result;
        const scopeElement = parent === document ? document.documentElement : parent;
        for (const root of found) {
            for (const complex of complexes) {
                const last = complex.compounds.length - 1;
                for (const element of root.querySelectorAll(complex.compounds[last].css)) {
                    if (matchesCompound(element, complex.compounds[last], scopeElement)
                        && matchesLeft(element, complex, last, scopeElement)) result.push(element);
                }
            }
        }
        return result;
    }
    /* [{ compounds, combinators }] per selector of the list, or null when no matching of our own is needed.
       The CSS is valid: the native query ran first. */
    function parseCombinators(css) {
        if (css.includes('/*')) return null;
        const separator = /[ \t\n\r\f>+~,]/, space = /[ \t\n\r\f]/;
        const list = [];
        let compounds = [], combinators = [], current = '', quote = '', depth = 0, scoped = false, needed = false;
        const end = () => {
            if (current || scoped) compounds.push({ css: current || '*', scope: scoped });
            current = ''; scoped = false;
        };
        for (let index = 0; index < css.length; index++) {
            const char = css[index];
            if (char === '\\') {
                const hex = /^\\[0-9a-fA-F]{1,6}[ \t\n\r\f]?/.exec(css.slice(index, index + 8));
                const length = hex ? hex[0].length : 2;
                current += css.slice(index, index + length); index += length - 1; continue;
            }
            if (quote) { current += char; if (char === quote) quote = ''; continue; }
            if (char === '"' || char === "'") { quote = char; current += char; continue; }
            if (char === '(' || char === '[') depth++;
            else if (char === ')' || char === ']') depth--;
            if (depth === 0 && separator.test(char)) {
                let combinator = ' ';
                for (; index < css.length && separator.test(css[index]); index++) if (!space.test(css[index])) combinator = css[index];
                index--;
                end();
                if (combinator === ',') { list.push({ compounds, combinators }); compounds = []; combinators = []; }
                else if (index < css.length - 1) { combinators.push(combinator); needed = true; }
                continue;
            }
            if (depth === 0 && char === ':' && /^:scope(?![\w-])/.test(css.slice(index, index + 7))) { scoped = true; needed = true; index += 5; continue; }
            current += char;
        }
        end();
        list.push({ compounds, combinators });
        return needed ? list : null;
    }
    function matchesCompound(element, compound, scopeElement) {
        return (!compound.scope || element === scopeElement) && element.matches(compound.css);
    }
    /* Whether the compounds left of index match above (or before) element. */
    function matchesLeft(element, complex, index, scopeElement) {
        if (index === 0) return true;
        const combinator = complex.combinators[index - 1], compound = complex.compounds[index - 1];
        const step = node => {
            const next = combinator === '+' || combinator === '~' ? node.previousElementSibling : parentOrHost(node);
            return next instanceof Element ? next : null;
        };
        for (let other = step(element); other; other = step(other)) {
            if (matchesCompound(other, compound, scopeElement)) {
                if (matchesLeft(other, complex, index - 1, scopeElement)) return true;
                /* The nearest match is enough when the step before it goes further the same way. */
                if ((combinator === ' ' || combinator === '~') && complex.combinators[index - 2] === combinator) return false;
            }
            if (combinator === '>' || combinator === '+') return false;
        }
        return false;
    }

    /* innerText, with the content of open shadow roots for an element that has them.
       documentRoots = rootsBelow(document). */
    function textReader(documentRoots) {
        const holders = new Set(), texts = new Map();
        for (const root of documentRoots.slice(1)) {
            for (let node = root.host; node && !holders.has(node); node = parentOrHost(node)) holders.add(node);
        }
        const textOf = element => {
            if (!holders.has(element)) return element.innerText || element.textContent || '';
            let text = texts.get(element);
            if (text !== undefined) return text;
            text = '';
            const add = child => {
                if (child.nodeType === Node.TEXT_NODE) { text += child.nodeValue; return; }
                if (child.nodeType !== Node.ELEMENT_NODE || child.matches('script,style,noscript,template')) return;
                /* What a slot shows is a light child of the host and is read there. */
                if (child.localName === 'slot' && child.assignedNodes().length) return;
                const display = getComputedStyle(child).display;
                if (display === 'none') return;
                const gap = /^(inline|contents|ruby)/.test(display) ? '' : ' ';
                text += gap + textOf(child) + gap;
            };
            for (const child of element.childNodes) add(child);
            for (const child of element.shadowRoot?.childNodes ?? []) add(child);
            texts.set(element, text);
            return text;
        };
        return textOf;
    }
    /* Content inside a shadow root that shows no text of its own: style, script, fallback of a filled slot. */
    function unrendered(element) {
        if (!(element.getRootNode() instanceof ShadowRoot)) return false;
        if (element.matches('script,style,noscript,template')) return true;
        return !!element.closest('slot')?.assignedNodes().length;
    }
    /* The shown text of each open shadow root below the scope, one string per root. */
    function shadowTexts(scope) {
        return rootsBelow(scope).slice(1).map(root => {
            const host = root.host, style = getComputedStyle(host);
            const hostShown = (style.display === 'contents' || host.checkVisibility()) && style.visibility === 'visible';
            const read = node => {
                if (node.nodeType === Node.TEXT_NODE) return node.parentNode === root && !hostShown ? '' : node.nodeValue;
                if (node.nodeType !== Node.ELEMENT_NODE || node.matches('script,style,noscript,template')) return '';
                if (node.localName === 'slot' && node.assignedNodes().length) return '';
                if (getComputedStyle(node).display === 'contents') return Array.from(node.childNodes, read).join('');
                return node.checkVisibility() ? node.innerText ?? node.textContent ?? '' : '';
            };
            return Array.from(root.childNodes, read).join('\n');
        });
    }
`;
