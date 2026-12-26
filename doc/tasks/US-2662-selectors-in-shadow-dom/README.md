# US-2662: Selectors enter open shadow roots

Epic: [EPIC-290](../../epics/EPIC-290.md). Findings B4 (shadow DOM), B6.2 and B6.8 of the
[ai-vision review](../../reviews/ai-vision-review-2026-12-26.md). Implemented after US-2661 and US-2664, before
US-2663.

## Goal

CSS, `text=`, `label=`, `role=` and the attribute engines find content in open shadow roots, and every step after
resolving (click, type, check, read, wait) works there. `css=` names the CSS engine. A selector that is really a
snapshot ref is answered with the ref form.

## Background

- `automation/page-scripts.ts` holds the one selector parser and resolver (`parseStep`, `resolveCandidates`,
  `selectTargets`) and the hit test (`HIT_TEST_SOURCE`). Every engine queries one tree (`querySelectorAll`,
  `ownerDocument.getElementById`, `parent.contains`).
- `automation/selector-execution.ts` is the only host entry. For `role=` it asks Chromium `Accessibility.queryAXTree`
  and passes the elements to the resolver.
- `automation/locator.ts` (actions, reads), `locator-reads.ts` (`count`, `query`, state reads), `queries.ts`
  (`waitFor`, getters), `snapshot.ts` (`resolveSelectorRoot`), `forms.ts`, `synthetic.ts` run page code through it.
- Refs into shadow DOM work today (they are `backendDOMNodeId`s).
- Browser pages, boards and `window.screen` share these modules through `AutomationSurface`.

## Reproduction (dev app, loopback page with an `<x-card>` open root, a nested root, a closed root)

| Call | Today |
|---|---|
| `snapshot()` | shows the shadow content, also the closed root's button |
| `click('role=button[name="Shadow button"]', { timeout: 1500 })` | "Element not found" after 1536 ms |
| `count` of `#inner`, `text=Shadow button`, `label=Shadow name`, `placeholder=`, `testid=`, `title=`, `alt=` | 0 |
| `count("x-card button")` | 1 (only the light child) |
| `waitFor({ text: "Card title" })` | times out: `document.body.innerText` has no shadow text |
| `click("#card")` (the host) | "covered by `<p>` "Deep text"": the hit test goes into the host's root and `el.contains` does not |
| `isEnabled({ ref })` of a button in a host with `aria-disabled="true"` | `true` (the snapshot says `[disabled]`) |
| `type({ ref }, "new")` on a contenteditable in a shadow root | "The contenteditable element does not own focus or the current selection." |
| `type({ ref }, "ghi", { synthetic: true, slowly: true })` on a shadow input with "def" | value `defghi` (not replaced) |
| `click("e999")` | 5017 ms, "Element not found." |
| `click("css=#light-same")` | `'css=#light-same' is not a valid selector` |

## What the experiments proved

A prototype of the resolver was built from `page-scripts.ts` and run in the dev app. Do not test these again.

- `queryAXTree` on the document returns the nodes of open, nested **and closed** roots. Their `ownerDocument` is the
  document, so the filter in `selector-execution.ts` keeps them. They are dropped by `parent.contains` in the `role`
  branch of `page-scripts.ts` (the epic design and the review do not say where).
- `host.innerText` and `body.innerText` have no shadow text. `innerText` of an element inside a root excludes slotted
  content and nested roots.
- `shadowRoot.querySelectorAll(':scope > x')` returns nothing. `matches()` on an element does not cross a boundary.
  `element.shadowRoot` is null for closed and user-agent roots.
- `compareDocumentPosition` across trees gives "disconnected, implementation specific": a composed comparator is needed.
- On a page without shadow roots the prototype gives the same result as today's resolver for 30 selectors of every engine.
- Playwright 1.65 (source read): combinators cross open roots (parent = parent element or shadow host). Order: one
  CSS selector returns the light-tree matches first, then each shadow root; composed order (host, light children, shadow
  content) is used only for comma lists and `or`. So "as in Playwright" in the epic design is true for combinators, not
  for the order.
- Focus and selection in a shadow root: after a click `element.getRootNode().activeElement` is the editor,
  `getRootNode().getSelection()` is inside it, and `window.getSelection().selectAllChildren(el)` plus
  `Input.insertText` replaces the text.

### Cost (page-side time of one resolve, ms; "before → after")

| Selector | 50,000 elements, no roots | 20,000 elements, 500 roots |
|---|---|---|
| click: `#root div:nth-child(100) button` | 0.6 → 6 | 0.1 → 16 |
| count: `button` (10,000 / 1,900 → 3,900 matches) | 192-267 → 219-247 | 10 → 25 |
| `text=` | 66 → 62 | 11 → 35 |
| `label=` / `placeholder=` | 12 / 15 → 12 / 16 | 2 / 1.5 → 6 / 5.5 |

Without roots the only new cost is one walk over the elements (3-5 ms at 50,000). `role=` is dominated by
`queryAXTree` and one `DOM.resolveNode` per node (50,000 elements: `count("role=button")` 2.8 s today), which does not
change: today those nodes are resolved too and then dropped.

## Design

| Rule | Owner |
|---|---|
| Walking open roots, one order, combinators over a boundary, the shown text of a host | new `automation/composed-tree.ts` (page source) |
| Which engines use it | `page-scripts.ts` (`resolveCandidates`) |
| `css=` | `shared/locator-grammar.ts` (`CSS_ENGINE_NAME`), parsed in `page-scripts.ts` |
| The point reaches the target | `page-scripts.ts` (`HIT_TEST_SOURCE`) |
| "This selector is a ref" and its text | `shared/locator-grammar.ts` (`refSelectorHint`, host only) |

- **Roots below a scope:** the scope, its own open shadow root, and every open root in them, nested ones too. Closed
  roots are never entered. A ref into a closed root still works, and a selector scoped by such a ref reads that tree.
- **With no root** every engine runs as today (CSS returns the native result, `text=` keeps its lines, the order is the
  same comparator result).
- **CSS:** each root is asked natively. When there is a root and the selector has a top-level combinator or `:scope`,
  the subject compound is also matched against ancestors through hosts, so `x-card button` and `x-card > button` match.
  `:has-text` and `:visible` stay filters on the result. Invalid CSS gives today's error (the native query runs first).
- **Order:** a host, its light children, then its shadow content, for strictness, `nth`, `count`, `query`,
  `allInnerTexts` and `first`. This matches the reading order of a snapshot.
- **Text:** an element that holds a root is read as: its own text nodes and children, then its root's, without
  `script`, `style`, `template`, hidden elements and slots that show something (that text is read at the light child).
  Fallback content of a filled slot is not a candidate. "Smallest match" uses the same containment (parent or host), so
  a slot and its light child give one match. A host with bare text in its root matches itself.
- **`waitFor` text / textGone:** `body.innerText`, then the text of each open root on its own. Without roots the
  result is today's.
- **Ref-like selectors:** `e78`, `f1-e78`, `[ref=e78]`, `ref:e78`, `aria-ref=e78`, `@e78`, `{ref:"e78"}` (the first
  step of a chain). `ref=e78` is valid grammar already. Only when nothing matches, or the CSS is invalid.

## Implementation plan

### 1. New `src/renderer/automation/composed-tree.ts`

One export, `COMPOSED_TREE_SOURCE` (page code, no outer references, `String.raw` so regex escapes are written once):

```js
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

/* Native per root. A combinator does not cross a shadow boundary natively, so those are matched here.
   found = rootsBelow(parent). */
function queryCss(parent, css, found) {
    const result = Array.from(parent.querySelectorAll(css));
    if (found.length === 1 && !(parent !== document && parent.getRootNode() instanceof ShadowRoot)) return result;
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
    return result;   // duplicates are removed by uniqueInDocumentOrder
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
/* Whether the compounds left of `index` match above (or before) `element`. */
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
/* The shown text of each open shadow root, one string per root. */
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
```

### 2. `src/renderer/automation/page-scripts.ts`

- `resolveCandidatesSource()` returns `COMPOSED_TREE_SOURCE + String.raw\`function resolveCandidates…\``.
- Inside `resolveCandidates`, before the step loop:

```js
let reader;
const rootsCache = new Map();
const roots = from => {
    let found = rootsCache.get(from);
    if (!found) rootsCache.set(from, found = rootsBelow(from));
    return found;
};
const queryAll = (from, css) => roots(from).flatMap(root => Array.from(root.querySelectorAll(css)));
const textOf = element => (reader ??= textReader(roots(document)))(element);
```

| Place | Before | After |
|---|---|---|
| css step | `result = [...parent.querySelectorAll(step.css)]` | `result = queryCss(parent, step.css, roots(parent))` (keep the `mode === 'query'` line above it) |
| `:has-text` | `element.innerText \|\| element.textContent \|\| ''` | `textOf(element)` |
| text step | the two `result` lines | with `roots(root).length === 1` keep them; else the code below |
| role | `parent.contains(fact.element)` | `openContains(parent, fact.element)` |
| label | `parent.querySelectorAll(…controls)` | `queryAll(parent, …controls)` |
| label | `control.ownerDocument.getElementById(id)` | `control.getRootNode().getElementById(id)` |
| label | `node.innerText \|\| node.textContent \|\| ''` of a referenced node | `textOf(node)` |
| `labelOwnText` | `return label.innerText \|\| label.textContent \|\| ''` | `return textOf(label)`; `walk` also iterates `node.shadowRoot?.childNodes ?? []` |
| attribute engines | `[...parent.querySelectorAll('*')]` | `queryAll(parent, '*')` |
| `selectTextCandidates` `depth` | `node = node.parentElement` | `node = parentOrHost(node)` |
| `uniqueInDocumentOrder` | its own comparator | `[...new Set(elements)].sort(documentOrder)` |

```js
// text step with shadow roots
result = queryAll(root, '*').filter(el => matchesValue(textOf(el), matcher) && !unrendered(el));
const outer = new Set();
for (const el of result) {
    for (let node = parentOrHost(el); node && !outer.has(node); node = parentOrHost(node)) outer.add(node);
}
result = result.filter(el => !outer.has(el));
```

- `HIT_TEST_SOURCE`: replace the `reaches` block (hit descent stays):

```js
// before
let reaches = hit === el || el.contains(hit);
let root = el.getRootNode();
while (!reaches && root instanceof ShadowRoot) { reaches = root.host === hit || root.host.contains(hit); root = root.host.getRootNode(); }
// after
/* Up from what was hit: the slot that shows a node, else its parent or the host of its root. */
let reaches = false;
for (let node = hit; node && !reaches; node = node.assignedSlot
    ?? (node.parentNode instanceof ShadowRoot ? node.parentNode.host : node.parentNode)) reaches = node === el;
/* The hit test does not enter a closed root, so its host counts for an element inside it. */
for (let root = el.getRootNode(); !reaches && root instanceof ShadowRoot; root = root.host.getRootNode()) {
    if (root.host.shadowRoot !== root) reaches = root.host === hit || root.host.contains(hit);
}
```

  Checked: host click reaches; shadow button, slotted button caption and closed-root button (ref) reach; a light child
  of the host laid over a shadow button is now "covered" (today a false success).

- `parseStep`:

```js
const engines = ${JSON.stringify([...LOCATOR_ENGINE_NAMES, REF_ENGINE_NAME, CSS_ENGINE_NAME].map(name => name + "="))};
…
if (engine === 'css=' && !source.slice(engine.length).trim()) throw new Error('css= requires a CSS selector.');
const step = { engine: engine ? engine.slice(0, -1) : 'css', source: engine ? source.slice(engine.length).trim() : source };
```

  `css=` is not added to `LOCATOR_ENGINE_NAMES` (that list makes the object keys). Works in any step, with suffixes.

### 3. `src/shared/locator-grammar.ts`

```ts
/** String-grammar-only name of the CSS engine (`css=`); the object form keeps `selector`. */
export const CSS_ENGINE_NAME = "css";

const REF_LOOKALIKES = [
    /^((?:f\d+-)?e\d+)$/,
    /^\[\s*ref\s*=\s*["']?((?:f\d+-)?e\d+)["']?\s*\]$/,
    /^(?:aria-ref\s*=|ref\s*:|@)\s*["']?((?:f\d+-)?e\d+)["']?$/,
    /^\{\s*["']?ref["']?\s*:\s*["']?((?:f\d+-)?e\d+)["']?\s*\}$/,
];

/** Host only: what to say when a selector that is really a snapshot ref matches nothing. */
export function refSelectorHint(selector: string): string | undefined {
    const first = selector.split(">>")[0].trim();
    for (const pattern of REF_LOOKALIKES) {
        const ref = pattern.exec(first)?.[1];
        if (ref) return `"${ref}" looks like a snapshot ref. Pass { ref: "${ref}" } (in a chain, write ref=${ref} >> …).`;
    }
    return undefined;
}
```

### 4. Messages that use `refSelectorHint` (selector locators only)

| Place | Today | With a ref-like selector |
|---|---|---|
| `locator.ts` `resolveActionablePoint` (all actions, screenshot target, drag, pointer members) | retries "Element not found." for 5 s | throws `Element not found. <hint>` at once: in the catch, after `lastReason` is set, `if (lastReason === "Element not found." && "selector" in locator)` |
| `locator.ts` `selectionTail`: "Strict locator matched 0 …", "Element not found or not visible: …", "Element not found: …" | | append the hint; pass it from `selectorPageFunction`, never from the `ref` branch of `runOnLocator` |
| `selectionTail` `missing` values | `getText`, `getValue`, `getAttribute`, `getHtml`, `boundingBox` return `null` | a `null` default throws `Element not found: … <hint>`; `false` (`isVisible`, `exists`) stays; `count` 0, `query`, `allInnerTexts` unchanged |
| `queries.ts` `waitFor` selector timeout | | append the hint |
| `snapshot.ts` `resolveSelectorRoot` "matched no elements" | | append (read the file again: US-2661 changes it) |
| `forms.ts` `setInputFiles`, `synthetic.ts` (two) "Element not found: …" | | append |
| `selector-execution.ts` `executeWithCandidates` | raw "is not a valid selector" for `ref:e78`, `{ref:"e78"}`, … | wrap the body; when the message includes `is not a valid selector` and there is a hint, throw the hint (with `cause`) |

A page with an `<e78>` element matches, so nothing changes for it.

### 5. After resolving

- `queries.ts` `waitFor` text / textGone:

```ts
const contains = await cdp.evaluate(`(() => { ${COMPOSED_TREE_SOURCE}
    if (!document.body && document.readyState === "loading") return null;
    const wanted = ${JSON.stringify(mode.text)};
    return !!document.body && (!!document.body.innerText?.includes(wanted) || shadowTexts(document.body).some(text => text.includes(wanted)));
})()`);
```

- `locator-reads.ts`: the `query` body sorts with `documentOrder`
  (`const matches = selected.slice().sort(documentOrder);`). `STATE_FN` `disabledByAria`:
  `node = node.parentElement` → `node = node.parentElement ?? node.getRootNode().host`.
- `forms.ts` `selectEditableContent` ownership check:

```js
const root = this.getRootNode();
const selection = root.getSelection ? root.getSelection() : window.getSelection();
return root.activeElement === this || (!!selection?.anchorNode && this.contains(selection.anchorNode));
```

- `synthetic.ts` `fillWithInsertText`, `typeSlowly`: find the focused element through roots before `select()`:
  `let el = document.activeElement; while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;`
- `lost-click.ts` recorder listener: `const target = event.composedPath()[0] ?? event.target;` (the window listener
  otherwise names the host, and two elements of one root look the same).

No change needed (checked by ref in the dev app, or by reading): scroll into view, clip check (walks hosts), forced
hover (walks hosts), check through a label, `select`, `setInputFiles`, element screenshot, `boundingBox`, snapshot
root (the AX tree holds shadow nodes), `focus`.

### 5a. `waitFor({ selector })` and `waitForSelector` take every locator form (added in the review)

Today an object locator or `{ ref }` ends in `selector.includes is not a function`, although the help names the ref. The
selector mode of `queries.ts` `waitFor` gets an `ElementLocator` from `resolveElementLocator` (callers:
`AutomationSurface.waitFor`, `waitForSelector` in `BrowserEditorFacade.ts` and its browser/board/screen siblings). For a ref the
state is read with `callOnRef` on the element; a ref that is stale, detached or whose frame is gone counts as not attached
(`detached` and `hidden` are satisfied), and a malformed ref or an unknown frame number is an error at once. The timeout text
names the ref or the compiled selector. Types: `selector?: IBrowserElementLocator` in `automation.d.ts`, `window.d.ts`,
`browser-editor.d.ts`; the help line that US-2661 leaves ("waitFor selector and waitForSelector take only a selector string")
goes. Test `shadow: waitFor takes an object locator and a ref`: `{ role, name }` in a shadow root, `{ ref }` with `visible`, then
remove the element and wait for `detached`.

### 6. Text

`scripting/ai-vision/browser-automation-members.ts`, `LOCATOR_GRAMMAR`:

```
- String: CSS (also css=), or an engine step: text=, role=, label=, placeholder=, testid=, title=, alt=.
  …
- Shadow DOM: every engine enters open shadow roots (never closed ones) and CSS combinators cross them
  (x-card button). nth order: a host, its light children, then its shadow content.
…
- Snapshot ref: { ref: "e12" }, not the string "e12". …
```

`waitFor` help: add "text and textGone include open shadow roots; a phrase split between two roots needs a
`text="…"` selector." `api/types/browser-editor.d.ts` (the selector comment above `IBrowserElementLocator`): add
"Selectors enter open shadow roots, never closed ones; css= names the CSS engine." `api/types/automation.d.ts`
`textGone`: the same note. `assets/editor-types` is regenerated by the dev server or the build.

Docs: `doc/architecture/browser/automation.md` (shared resolver paragraphs: shadow roots, `composed-tree.ts`),
`doc/architecture/scripting/automation.md`, `doc/architecture/key-files/automation-mcp.md` (new module). At
completion: `assets/guides/agents/browser-automation.md` (shadow DOM, `css=`, ref hint) and `assets/guides/whats-new.md`
("Selectors find content inside open shadow roots; a selector that matched one element can now match several").

### Checklist

- [x] Fixtures and UI tests; see them fail.
- [x] `composed-tree.ts`, `page-scripts.ts`, `locator-grammar.ts`.
- [x] Ref hint: `locator.ts`, `queries.ts`, `snapshot.ts`, `forms.ts`, `synthetic.ts`, `selector-execution.ts`.
- [x] `queries.ts` text, `locator-reads.ts`, `forms.ts`, `synthetic.ts`, `lost-click.ts`.
- [x] Text and docs; `npm run typecheck`, `npm run lint`; tests by name; a live check.
- [x] At completion: `assets/guides/agents/browser-automation.md` and `assets/guides/whats-new.md`.

## Changes from the plan

The snippets of section 1 and 2 are the plan; the code differs in these places.

- `labelOwnText`: the walk of a shadow root meets text nodes without a parent element, so the visibility is then
  asked of the host. The walk also skips a filled slot, as the text reader does.
- `resolveCandidates` `roots(from)`: an element of a document that has no open root is not walked again, so a chain
  with many matches costs one walk per resolve. An element inside a root (also a closed one, by ref) is walked.
- `refSelectorSuffix` (`locator-grammar.ts`) is the shared "not found" ending. The hint leaves out the chain form for
  a frame ref (`f1-e12`), which a `ref=` step does not take.
- `ref.ts` `GoneRefError` marks a removed element, a replaced document and a closed frame, so `waitFor` of a ref does
  not read message texts. A removed text node counts too.
- `waitFor` mode `selector` carries an `ElementLocator`; its page state is read by `isInState` in `queries.ts`.
- `window.d.ts` needs no edit: it takes `waitFor` from `IAutomationMethods`.
- The lost-click change is tested: a button that is replaced on `mousedown` inside a root is named in the error.
- The app window: Electron's `<webview>` holds an open shadow root with an `iframe`, so `window.screen` selectors run
  the composed path when a browser page is open.

## Results

Red, before the code change (`--area browser/automation/shadow,boards/automation --test "shadow:"`, desktop 2):
0 passed, 10 failed, 0 skipped. Reasons as expected: "Element not found" for `role=`, 2 buttons instead of 7, 1
instead of 4 for `x-card button`, "covered by `<p>` \"Deep text\"" for a click on the host, a timeout of `waitFor`
text, `selector.includes is not a function`, "matched no elements" for the snapshot root, 5 s for `click("e999999")`,
and on the board a timeout of `waitFor` text.

Green, after it: the 9 browser tests and the board test passed, 0 skipped.

The minifying bundle (rolldown) keeps `COMPOSED_TREE_SOURCE` and the resolver text unchanged (only the existing
`VISIBLE_FN`, which is built with `toString()`, is minified) and it parses.

On a page without shadow roots, old and new resolver gave the same elements and errors for 45 selectors.

### Measured (dev app, page-side time of one resolve, median of 5, ms, before → after)

| Selector | 50,000 elements, no roots | 20,000 elements, 500 roots |
|---|---|---|
| `#root div:nth-child(100) button` (action) | 0.3 → 2.7 | 0.1 → 11.6 |
| `button` (10,000 / 1,900 → 3,900 matches) | 206 → 198 | 9.7 → 21.7 |
| `#root > div button` | 263 → 198 | 9.5 → 11.3 |
| `text=Row 77` | 62 → 64 | 11 → 28 |
| `label=nothing` | 17 → 20 | 2.1 → 5.1 |
| `placeholder=Field 77` | 15 → 19 | 1.5 → 4.1 |

Whole calls through `call` at 50,000 elements: `count("button")` 329 → 226 ms, `count("text=Row 77")` 118 → 102 ms,
`click` 103 → 117 ms.

## UI tests

`integration-test/tests/browser/automation/shadow/shadow-selectors.test.mjs`, names start with `shadow:`
(`--area browser/automation/shadow --test "shadow"`).

Fixture `integration-test/fixtures/http/browser/automation/shadow.html`, all inline:

- `<x-card id="card">`, open root: `<style>.box{…}</style><div class="box">` with `<h2 title="Shadow title">Card title`,
  `<img alt="Shadow logo">`, `button#inner "Shadow button"`, `label[for=n] "Shadow name"` + `input#n`,
  `span#ref-label` + `input#r[aria-labelledby=ref-label]`, `input[placeholder="Shadow search"]`, a label with a
  `display:none` checkbox `#agree` "Shadow agree", `<slot>`, `<x-deep>`, `<p>Price: <x-price>` (root holds bare `10`),
  `div#edit[contenteditable]`, `button#slotbtn > slot[name=btn]`. Light children: `<span>Slotted text</span>`,
  `button.light-btn "Light button"`, `<span slot="btn">Slot caption</span>`.
- `x-deep` root: `<p>Deep text</p><button id="deep" data-testid="deep">Deep button`.
- `x-closed` (closed root, keeps `this.__root`): `button "Closed button"`.
- `x-same` root with `button#shadow-same "Same"`, then a light `button#light-same "Same"`.
- `x-off[aria-disabled=true]` root with `button "Off button"`; `<e78 id="custom">custom element e78</e78>`.
- `window.log`: a `document` click listener that pushes `event.composedPath()[0]`'s id.

| Test | Steps | Today |
|---|---|---|
| `shadow: every engine reaches open and nested roots` | `click` by `role=button[name="Deep button"]`, `text=Shadow button`, `#deep`, `css=#inner`, `testid=deep`; `type("label=Shadow name")`, `type("label=Referenced label")`, `type("placeholder=Shadow search")`; `check("label=Shadow agree")`; `innerText("title=Shadow title")`; `count("alt=Shadow logo")` 1; `count("text=\"Price: 10\"")` 1; `count("text=Slotted text")` 1 | not found |
| `shadow: strictness and nth follow one order over light and shadow` | `allInnerTexts("button")` and `query("button", { fields: ["text"] })` give 7 buttons: the light child, `inner`, deep, the slot button (its text is empty), shadow Same, light Same, off; `click("text=Same")` rejects "Ambiguous"; `click("button >> nth=1")` logs `inner`; `click("text=Same", { nth: 1 })` logs `light-same` | 2 buttons only |
| `shadow: combinators, chains and ref scopes cross the boundary` | `count("x-card button")` 4; `count("x-card .box > button")` 2; `count("#card >> .box >> :scope > button")` 2; `count('x-card:has-text("Card title")')` 1; `ref=<host ref> >> role=button[name="Deep button"]` clicks | 1, 0 |
| `shadow: a closed root stays closed` | `count('role=button[name="Deep button"]')` 1 while `count` of `x-closed button`, `role=button[name="Closed button"]`, `text=Closed button` is 0; `waitFor({ text: "Closed button", timeout: 500 })` rejects | fails on the first count |
| `shadow: actions work on a host and inside a root` | `click("#card")` succeeds; `click("#slotbtn")`; `type("#edit", "new")` and read it; `type("#n", "abc", { synthetic: true, slowly: true })` twice leaves `abc`; `isEnabled('role=button[name="Off button"]')` false; lay a light child of the host over `#inner` (evaluate), `click("#inner", { timeout: 500 })` rejects "covered by" | host "covered", edit fails |
| `shadow: waitFor text and textGone read open roots` | `waitFor({ text: "Card title" })`; hide `#card`, `waitFor({ textGone: "Card title" })` | timeout |
| `shadow: a snapshot root and an element screenshot take a selector into a root` | `snapshot({ root: "x-deep p" })` holds "Deep text"; `screenshot({ target: "#deep" })` returns an image | not found |
| `shadow: a bare ref is answered at once` | time `click("e999999")`: rejects `{ ref: "e999999" }` in under 2000 ms; `type`, `click("[ref=e999999]")`, `click("ref:e999999")`; `getText` and `waitFor({ selector: "e999999", timeout: 300 })` name it; `count` 0, `isVisible` false, `exists` false; `click("e78")` logs `custom`; `click({ ref })` from a snapshot works | 5000 ms, plain text |

Board: fixture `integration-test/fixtures/boards/automation/shadow-board/` (`board-manifest.json`, `index.html`,
`app.js`: one `x-panel` with an open root holding `button "Panel button"` and `input[aria-label="Panel name"]`; scripts
in files because of the board CSP) and `integration-test/tests/boards/automation/shadow.test.mjs`:
`shadow: a board page's shadow root is reached` (click by role and `css=`, `type` by label, `waitFor({ text })`),
using `fixtureBoard`, `trustFixtureBoard`, `openBoardPage` as `background.test.mjs` does.

Also run the existing `browser/automation/actions` tests that touch the same code by name (label check, hit test).

## Concerns

| Concern | Decision |
|---|---|
| Order differs from Playwright for one CSS selector (it lists light matches first) | Keep the design's order: it is what an agent counts in a snapshot. Change the epic line to "One order over all roots: a host, its light children, then its shadow content" (drop "as in Playwright") |
| A selector that matched one element can now match several | Intended (Playwright does the same); say it in What's New |
| `window.screen`: Monaco puts its context menu in a shadow root | It becomes addressable; no special rule |
| `:has()`, `:is()`, `:not()` with a combinator inside do not cross a boundary; `:host` is per root, native | Accept; no code |
| `waitFor` text does not find a phrase split over a boundary | Accept; the `text="…"` selector finds it (help says so) |
| `innerText`, `getText`, `getHtml` of a host have no shadow text | Keep: they are the DOM reads (Playwright too) |
| Playwright does not match a host whose root holds only bare text | We do (it is the only element that shows it) |
| The first `label=` on a page with 20,000 controls takes 17 s | Today's behaviour (Chromium `labels`), same with and without this task. Not fixed here |
| Own selector code elsewhere | `BrowserGuest` `fullscreen(selector)` is CSS only in the main tree: unchanged. `site-extension-helpers.ts` resolves no selectors. `tests` and page models use the facade, so they get the new behaviour. `ui.highlightElement` is for the app UI: unchanged |
| `BOARD_BRIDGE_VERSION` | No bump: `window.persephone` does not change (as the other tasks of the epic). A board that drives a browser page by `persephone.call` sees the new selectors; the epic owner can add a history line |
| `focus()` by ref in a closed root reports "could not receive DOM focus" | Exists today; out of scope |
| US-2663 comes next | It splits `parseStep` and moves the "why not reached" block; the changes here are inside the reach test and compatible. `frame=css=#pay` works |
| US-2664 edits `selectOption` in `forms.ts` | This task edits `selectEditableContent` and `setInputFiles` only |

## Acceptance criteria

1. Every engine finds content in open and nested shadow roots, and actions on it succeed, on browser pages and boards.
2. Closed roots are never matched by a selector or by `waitFor` text.
3. `x-card button` and `x-card > button` match across the boundary.
4. Strictness, `nth`, `query` and `allInnerTexts` use one order.
5. On a page without shadow roots results are unchanged; the added time is one element walk per resolve.
6. A host can be clicked; an overlay over a shadow element is reported.
7. `css=` works in any step; an empty `css=` says what is missing.
8. A ref-like selector with no match is answered with the ref form, actions at once.
9. New tests pass; typecheck and lint pass.

## Files changed

| File | Change |
|---|---|
| `src/renderer/automation/composed-tree.ts` | new: roots, order, CSS over boundaries, shown text |
| `src/renderer/automation/page-scripts.ts` | engines use it, hit test, `css=` |
| `src/shared/locator-grammar.ts` | `CSS_ENGINE_NAME`, `refSelectorHint` |
| `src/renderer/automation/locator.ts` | ref hint |
| `src/renderer/automation/selector-execution.ts` | ref hint for invalid CSS |
| `src/renderer/automation/queries.ts` | `waitFor` text in roots, ref hint |
| `src/renderer/automation/locator-reads.ts` | order, `aria-disabled` through hosts |
| `src/renderer/automation/forms.ts` | contenteditable in a root, ref hint |
| `src/renderer/automation/synthetic.ts` | focused element in a root, ref hint |
| `src/renderer/automation/snapshot.ts` | ref hint |
| `src/renderer/automation/lost-click.ts` | recorder names the element inside a root |
| `src/renderer/scripting/ai-vision/browser-automation-members.ts` | help text |
| `src/renderer/api/types/browser-editor.d.ts`, `automation.d.ts` | comments |
| `doc/architecture/browser/automation.md`, `doc/architecture/scripting/automation.md`, `doc/architecture/key-files/automation-mcp.md`, `assets/guides/agents/browser-automation.md`, `assets/guides/whats-new.md` | text |
| `integration-test/…` | fixtures and tests above |

## Files that need no change

`AutomationSurface.ts`, `action-pipeline.ts`, `mouse.ts`, `drag.ts`, `focus.ts`, `keyboard.ts`, `input.ts`,
`pointer-actions.ts`, `hover-pseudo-state.ts`, `page-state.ts`, `ref.ts`, `context-loss.ts`, `wait-for-function.ts`,
`CdpSession.ts`, `BrowserTargetModel.ts`, `BoardTargetModel.ts`, `main/*`.
