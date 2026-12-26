# US-2664: Select by label, one URL pattern, `await` in evaluate

Epic: [EPIC-290](../../epics/EPIC-290.md). Review findings B6.1, B6.3, B6.6 and D3 of
[ai-vision review 2026-12-26](../../reviews/ai-vision-review-2026-12-26.md).

## Goal

`select` takes an option's label, `waitForResponse`, `waitForURL` and `route` read a URL string by one rule and say how
they read it when a wait times out, and `evaluate` takes a code string with top-level `await`.

## Background

| Part | Owner today |
|---|---|
| `select`, `fillForm` select fields | `selectOption` in `src/renderer/automation/forms.ts`, used by browser pages, boards and `window.screen` through `AutomationSurface` |
| URL string and regex rules | `compileWirePattern` in `src/main/cdp/url-pattern.ts`; callers `cdp-waits.ts` (`stringMode: "exact"`), `cdp-navigation-wait.ts` (`"exact"`), `cdp-request-routes.ts` (`"glob"`, limit 2,000) |
| Pattern to wire | `toWirePattern` in `src/renderer/automation/navigation.ts` (string passes through; `RegExp` and `{ regex }` become `{ source, flags }`) |
| Code strings | `evaluateStringCode` in `src/renderer/automation/queries.ts` (`evaluateInTarget`) |
| Secret-field hint | `isPasswordInput` in `src/renderer/automation/snapshot.ts` |

Do **not** edit `snapshot.ts`, `ref.ts`, `page-scripts.ts`, `selector-execution.ts` or `locator.ts` (other tasks of the
epic change them).

## Reproduction (dev app, loopback server, agent-opened Incognito page)

| Call | Result today |
|---|---|
| `select("#color", "Red")` where the option is `value="r"`, text `Red` | `No option with value "Red".` (41 ms) |
| `waitForResponse("/api/data", { timeout: 1500 })`, then the page fetches `/api/data` | `Timed out waiting for response after 1500 ms (timeout 1500 ms).` |
| `waitForURL("/form")` and `waitForURL("**/form")` on `…/form` | `Timed out waiting for URL match after 1500 ms …` (both) |
| `evaluate("await fetch('/api/data')")` | `SyntaxError: await is only valid in async functions and the top level bodies of modules` |
| `evaluate("return await 1")` | `SyntaxError: Illegal return statement` |
| `window.screen.evaluate("await 1")` | the same `SyntaxError` |

### Facts measured with raw CDP (they decide the design of part C)

- A string that does not compile fails in `Runtime.evaluate` with no `stackTrace`, and `Runtime.compileScript` of the
  same string reports the same exception. A `SyntaxError` that the code throws itself (`JSON.parse("{")`,
  `eval("await 1")`, `new Function("await 1")`, `throw new SyntaxError(…)`) has a `stackTrace`, and `compileScript`
  accepts the string. So `compileScript` is a proof that nothing ran.
- `Runtime.compileScript` needs the Runtime domain: after `Runtime.disable` it fails with `Runtime agent is not enabled`.
  `Runtime.enable` first is safe (a no-op when enabled).
- The message does not say that `await` is the reason. `(await fetch(u)).status` gives `Unexpected identifier 'fetch'`,
  `await (await fetch(u)).json()` gives `missing ) after argument list`, `[await 1]` gives `Unexpected number`,
  `for await` gives `Unexpected reserved word`. A test of the message is wrong.
- `replMode: true` runs all of them. It does **not** await the last value: `const r = await fetch(u); r.json()` returns
  a `Promise` object. `Runtime.callFunctionOn` on that object with `function() { return this; }` and
  `awaitPromise: true, returnByValue: false` awaits a promise and a thenable, and keeps a function as a handle (so a
  function result is still invoked with `args`). A rejection comes back as `exceptionDetails` with the error.
- `replMode` works on a page with `Content-Security-Policy: default-src 'none'; script-src 'none'` and in the app window.
- `replMode` lets a later `replMode` run declare the same `const` / `let` again. It does not let it redeclare a name of
  the page or of a plain `evaluate`.
- A rejected promise as the last value of a `replMode` run also raises `unhandledrejection` in the page (and one
  `pageErrors()` entry) before the second call handles it.
- For a runtime error in `replMode`, `exceptionDetails.lineNumber` is one higher than usual (the `stackTrace` is right).
  Only the site-extension loader reads it, and its code is inside a non-async function, so it never succeeds in `replMode`.

## Design

### A. `select`: value, then label

For each requested string: all options with that `value` (today's rule, duplicates included); else the first option
whose label matches. The label is `option.label || option.text`, compared exactly after white space is normalized on
both sides (Playwright's rule). Value wins over label. The selection loop stays as today, so a single select with
duplicate values behaves as before. The page returns the miss as data; the host writes the error.

The secret rule gets one owner, `src/renderer/automation/secret-field.ts`:

```ts
/** DOM hints that a control holds a secret; nothing in the accessibility tree says it. */
export function looksLikeSecretField(hints: { autocomplete?: string | null; name?: string | null; id?: string | null }): boolean {
    const lower = (text?: string | null) => (text ?? "").toLowerCase();
    return /current-password|new-password/.test(lower(hints.autocomplete))
        || /passw|pwd/.test(`${lower(hints.name)} ${lower(hints.id)}`);
}
```

**Follow-up edit in `snapshot.ts`, applied after US-2661** (by the epic owner, not by this task's implementer):

```ts
// before
return attribute.get("type") === "password"
    || /current-password|new-password/.test(attribute.get("autocomplete") ?? "")
    || /passw|pwd/.test(`${attribute.get("name") ?? ""} ${attribute.get("id") ?? ""}`);
// after   (import { looksLikeSecretField } from "./secret-field";)
return attribute.get("type") === "password"
    || looksLikeSecretField({ autocomplete: attribute.get("autocomplete"), name: attribute.get("name"), id: attribute.get("id") });
```

### B. One URL rule (`url-pattern.ts`)

A string means, in this order:

1. the exact text (always tried first, also when it holds `*` or `\`);
2. a glob: `*` stays within a path segment, `**` crosses `/`, `\*` is a literal asterisk, `?` is literal;
3. when it starts with `/`: 1 and 2 against the **path** of the URL on any host, with the query only when the pattern has
   `?` before any `#`, and the hash only when it has `#`. Otherwise 1 and 2 are against the whole URL.

Regex patterns are unchanged.

### C. `evaluate` with top-level `await`

Run as today. Only if the result is a `SyntaxError`, the code contains the word `await`, and `compileScript` rejects
the string: run it with `replMode: true` and await its last value. Nothing has run before, so nothing runs twice. The
result of the second run is the answer, also when it is an error (`await 1 +` then says `Unexpected end of input`).

## Implementation plan

Write the UI tests first and see them fail.

### 1. `src/renderer/automation/secret-field.ts` (new)

The function above.

### 2. `src/renderer/automation/forms.ts`

Add `import { looksLikeSecretField } from "./secret-field";` and replace the body of `selectOption` after
`if (values.length === 0) …`:

```ts
// before
const selected = await runOnLocator<boolean>(action.cdp, locator, "action", options.nth, `… No option with value …`);
if (!selected) throw new Error("Select failed.");

// after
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
```

Add above `selectOption`:

```ts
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
```

In a template literal the page regexes need the doubled backslashes shown. `fillForm` calls `selectOption`, so it needs
no change. The `input` / `change` events stay.

### 3. `src/main/cdp/url-pattern.ts`

Remove `stringMode`, `flags`, `CompiledWirePattern.kind/source/flags` (no caller reads them). `flags` of a regex
descriptor is optional everywhere (the only sender, `toWirePattern`, always sends it). `limit` and `strictKeys` stay
(routes only). Replace the file's content below the imports, and update the header comment:

```ts
export interface WirePatternOptions {
    /** Reject descriptor keys other than `source` and `flags` (routes). */
    strictKeys?: boolean;
    /** 1..max characters for a string and for a regex `source` (routes). */
    limit?: { max: number };
    errors: WirePatternErrors;
}

export interface CompiledWirePattern {
    /** Stable identity, equal for patterns that match the same way (unroute-by-pattern). */
    key: string;
    test: (url: string) => boolean;
    /** The pattern, how it was read and what of a URL it is compared with, for a wait's timeout error. */
    description: string;
}

const MAX_DESCRIBED_CHARS = 200;
const cut = (text: string): string => text.length > MAX_DESCRIBED_CHARS ? `${text.slice(0, MAX_DESCRIBED_CHARS)}…` : text;

export function compileWirePattern(value: unknown, options: WirePatternOptions): CompiledWirePattern {
    const { errors } = options;
    if (typeof value === "string") {
        if (outOfLimit(value, options)) throw new Error(errors.length);
        return compileUrlString(value);
    }
    if (!isRecord(value) || typeof value.source !== "string" || (value.flags !== undefined && typeof value.flags !== "string")
        || (options.strictKeys && Object.keys(value).some((name) => name !== "source" && name !== "flags"))) {
        throw new Error(errors.shape);
    }
    if (outOfLimit(value.source, options)) throw new Error(errors.length);
    let matcher: RegExp;
    try { matcher = new RegExp(value.source, value.flags as string | undefined); }
    catch { throw new Error(errors.invalidRegex); }
    return {
        key: JSON.stringify(["regex", matcher.source, matcher.flags]),
        test: (url) => { matcher.lastIndex = 0; return matcher.test(url); },
        description: `/${cut(matcher.source)}/${matcher.flags} (regex: searched in the whole URL)`,
    };
}

/**
 * One rule for a string: the exact text, or a glob; a string that starts with `/` is compared with the path of any host,
 * with the query only when it has `?` and the hash only when it has `#`.
 */
function compileUrlString(pattern: string): CompiledWirePattern {
    const glob = pattern.includes("*") || pattern.includes("\\") ? new RegExp(globToRegex(pattern)) : undefined;
    const matchesText = (text: string): boolean => text === pattern || !!glob?.test(text);
    const shown = JSON.stringify(cut(pattern));
    const key = JSON.stringify(["string", pattern]);
    if (!pattern.startsWith("/")) {
        return { key, test: matchesText, description: `${shown} (${glob ? "glob" : "exact URL"}: compared with the whole URL)` };
    }
    const hashAt = pattern.indexOf("#");
    const withHash = hashAt >= 0;
    const withQuery = (withHash ? pattern.slice(0, hashAt) : pattern).includes("?");
    const parts = ["path", ...(withQuery ? ["query"] : []), ...(withHash ? ["hash"] : [])].join(" + ");
    return {
        key,
        test: (url) => { const path = pathOfUrl(url, withQuery, withHash); return path !== undefined && matchesText(path); },
        description: `${shown} (path: compared with the ${parts} of the URL, on any host)`,
    };
}

const URL_PARTS = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*([^?#]*)(\?[^#]*)?(#[\s\S]*)?$/i;

/** The path of a URL as Chromium writes it; `undefined` for a URL without `://` (`data:`, `about:`, `blob:`). */
function pathOfUrl(url: string, withQuery: boolean, withHash: boolean): string | undefined {
    const parts = URL_PARTS.exec(url);
    if (!parts) return undefined;
    return (parts[1] || "/") + (withQuery ? parts[2] ?? "" : "") + (withHash ? parts[3] ?? "" : "");
}
```

`outOfLimit`, `globToRegex` and `escapeRegex` stay. These functions passed 29 cases in a scratch run (path, query, hash,
glob, `\*`, exact text with `*`, `data:`, `about:`, `file:`, regex metacharacters in a path).

### 4. `src/main/cdp/cdp-request-routes.ts`

In `ROUTE_PATTERN_OPTIONS` delete `stringMode: "glob", flags: "required",`. Change `errors.shape` to
`"A route pattern must be a URL string (exact, glob or /path) or a regular expression descriptor."`.

### 5. `src/main/cdp/cdp-waits.ts`

Keep the compiled pattern (`const compiled = compileWirePattern(pattern, { errors: … })`, `const matches = compiled.test`),
without `stringMode` / `flags`. Declare `requests` and `let unmatched = 0;` before `createWait`, then:

```ts
// after
const notMatched = (): string => {
    const pending = [...requests.values()].find(request => matches(request.url));
    if (pending) return pending.response ? "A matching response arrived, but its body did not finish loading."
        : "A matching request has no response yet.";
    return `Responses that arrived and did not match: ${unmatched}.`;
};
const wait = createWait<BrowserResponseResult>(waitMs, () => new Error(
    `Timed out waiting for response after ${waitMs} ms (timeout ${waitMs} ms). Pattern ${compiled.description}. ${notMatched()}`));
```

In the `Network.responseReceived` branch, after `tracked.response = …`: `if (!matches(tracked.url)) unmatched++;`. The
start of the message is unchanged (an existing test reads it). No URL of the page goes into this message.

### 6. `src/main/cdp/cdp-navigation-wait.ts`

```ts
// before
let urlMatches: (url: string) => boolean = () => true;
if (kind === "url") { urlMatches = compileWirePattern(request.urlPattern, { stringMode: "exact", flags: "optional", errors }).test; }
…
const wait = createWait<NavigationResult>(timeout, () => navigationTimeoutError(kind, timeout));
// after
let urlMatches: (url: string) => boolean = () => true;
let timeoutDetail = (): string => "";
if (kind === "url") {
    const pattern = compileWirePattern(request.urlPattern, { errors });
    const others = new Set<string>();
    let matched = false;
    urlMatches = (url) => {
        const ok = pattern.test(url);
        if (ok) matched = true;
        else if (url) others.add(url);
        return ok;
    };
    timeoutDetail = () => ` Pattern ${pattern.description}. ` + (matched
        ? `A matching URL was reached, but the page did not reach "${waitUntil}".`
        : `Page URLs seen during the wait that did not match: ${others.size}.`);
}
const timeoutError = () => new Error(navigationTimeoutMessage(kind, timeout) + timeoutDetail());
```

`navigationTimeoutError` becomes `navigationTimeoutMessage(kind, timeout): string` (same text). `armRecoveryWait` takes
`timeoutError` instead of building its own. `waitForNavigation` takes no pattern: its message does not change.

### 7. `src/renderer/automation/queries.ts`

In `evaluateStringCode`:

```ts
// before
const evaluated = await cdp.send("Runtime.evaluate", { expression: code, returnByValue: false, awaitPromise: true });
if (evaluated.exceptionDetails) throw new EvaluationError(cdpExceptionMessage(evaluated.exceptionDetails, "Evaluation failed"), evaluated.exceptionDetails.lineNumber);

// after
const request = { expression: code, returnByValue: false, awaitPromise: true };
let evaluated = await cdp.send("Runtime.evaluate", request);
if (evaluated.exceptionDetails && await failsToCompileForAwait(cdp, code, evaluated.exceptionDetails)) {
    evaluated = await evaluateWithTopLevelAwait(cdp, request);
}
if (evaluated.exceptionDetails) throw new EvaluationError(stringErrorMessage(evaluated.exceptionDetails), evaluated.exceptionDetails.lineNumber);
```

New functions:

```ts
/**
 * A string with top-level `await` does not compile, so nothing of it has run. `compileScript` proves it: a SyntaxError
 * that the code threw itself (JSON.parse, eval) compiles.
 */
async function failsToCompileForAwait(cdp: CdpSession, code: string, details: { exception?: { className?: string } }): Promise<boolean> {
    if (details.exception?.className !== "SyntaxError" || !/\bawait\b/.test(code)) return false;
    await cdp.send("Runtime.enable");
    const compiled = await cdp.send("Runtime.compileScript", { expression: code, sourceURL: "", persistScript: false });
    return !!compiled.exceptionDetails;
}

/** The DevTools console's way to run a script. It does not await the last value, so that is done here. */
async function evaluateWithTopLevelAwait(cdp: CdpSession, request: object) {
    const evaluated = await cdp.send("Runtime.evaluate", { ...request, replMode: true });
    const objectId: string | undefined = evaluated.result?.objectId;
    if (evaluated.exceptionDetails || !objectId) return evaluated;
    try {
        return await cdp.send("Runtime.callFunctionOn", {
            objectId, functionDeclaration: "function() { return this; }", awaitPromise: true, returnByValue: false,
        });
    } finally {
        await cdp.send("Runtime.releaseObject", { objectId }).catch((): undefined => undefined);
    }
}

/** The page's message, with the way out for the two forms that a code string cannot have. */
function stringErrorMessage(details: Parameters<typeof cdpExceptionMessage>[0]): string {
    const message = cdpExceptionMessage(details, "Evaluation failed");
    if (message === "SyntaxError: Illegal return statement") {
        return `${message}. A code string is not a function body: end it with the value, or pass "async () => { …; return value; }".`;
    }
    if (message === "ReferenceError: await is not defined") {
        return `${message}. "await(" or "await [" was read as a name here: wrap the code in "async () => { … }".`;
    }
    return message;
}
```

`waitForFunction` takes a function source, not a script; no change. Function values (`code.toString()` path) are unchanged.

### 8. Agent-facing text

`src/renderer/scripting/ai-vision/browser-automation-members.ts`:

| Member | Change |
|---|---|
| `select` summary | `Pick options of a native <select> by value or label; custom dropdowns: click() + pressKey().` |
| `select` help | add: `Each string is an option's value, else its label (exact, white space normalized).` |
| `evaluate` help | add: `A string may use await at top level: it then runs as in the DevTools console (end with the value, no return; write ({ a: await x }) with parentheses).` |
| `waitForResponse` summary (signature unchanged) | `Wait for a final response (URL, glob, /path or regex); start it before the trigger.` |
| `waitForResponse` help | replace `A string matches the final URL exactly;` with: `A string is the exact URL or a glob (* stops at /, ** crosses /, \* is a literal *); one that starts with / is compared with the path on any host, with ?query and #hash only when it has them.` Keep the `{ regex, flags? }` sentence. |

`src/renderer/scripting/api-wrapper/browser/browser-editor-facade-definitions.ts`:

| Member | Change |
|---|---|
| `waitForURL` | summary `Wait for a main-frame URL: exact, glob, /path or regex.`; signature `waitForURL(pattern: string \| { regex, flags? }, options?)`; help `A string is read as in waitForResponse.$help.` |
| `route` | summary `Answer matching requests (URL, glob, /path or regex) from JSON; newest wins.`; in help replace the sentence `A string is a full-URL glob (…)` with `A string is read as in waitForResponse.$help.` |

`.d.ts` comments (then let the dev server copy them to `assets/editor-types/`, and check the copies changed):
`automation.d.ts` (`evaluate`: top-level await; `select`: value, then label; `waitForResponse`: the rule),
`board-editor.d.ts` and `window.d.ts` (`waitForResponse`), `browser-editor.d.ts` (`waitForURL`, `route`,
`BrowserUrlPattern`: the rule). `navigation.ts`: the `UrlPatternInput` comment.

### 9. Guides and developer docs

| File | Change |
|---|---|
| `assets/guides/agents/browser-waits.md` | Replace "`waitForURL` accepts exact strings or regular expressions" and "A string matches the URL exactly; use a RegExp when query parameters vary" with the one rule and one path example; say what a timeout error names. |
| `assets/guides/agents/browser-request-routing.md` | "Match a request": the one rule (exact, glob, `/path`). Add: these patterns are not the `requestRules` of a site extension, nor a board's `browserUrlMasks`. |
| `assets/guides/agents/web-app-tests/call-boundary-and-examples.md` | "URL strings use full-URL globs …": the one rule. |
| `assets/guides/agents/browser-automation.md` | `select()` takes value or label; `evaluate()` takes top-level `await`. |
| `doc/architecture/browser/automation.md` | `select`, the URL rule in "Page events, waits, and navigation" and "Network response inspection", the two-step run of a code string. |
| `doc/architecture/key-files/automation-mcp.md` | Row for `secret-field.ts`; the `url-pattern.ts` row names the string rule. |
| `assets/guides/whats-new.md` | One line under 5.0.27 Improvements (read again directly before the edit; other tasks add lines). |

### 10. UI tests

**A. New module** `integration-test/tests/browser/automation/select-evaluate/select-evaluate.test.mjs` with the fixture
`integration-test/fixtures/http/browser/automation/select-evaluate.html`:

- `#color`: `<option value="r">Red</option>`, `<option value="b">` text with line break and double spaces around
  "Blue color", an `<optgroup>` with `<option value="g" label="Green   light">other text</option>`,
  `<option value="Red">Crimson</option>`, `<option value="">None</option>`;
- `#sizes` (`multiple`): `s` Small, `m` Medium, `l` Large;
- `#many`: 14 options `o1`…`o14`, labels `Option 1`…`Option 14`;
- `#password-hint`: options `alpha`, `beta`.

| Test name | Steps | Without the fix |
|---|---|---|
| `select takes an option's label after its value` | `select("#color","Blue color")` → `getValue` `b`; `"Green light"` → `g`; `"Red"` → `Red` (value wins over the label of `r`); `""` → `""`; `select("#sizes",["Small","l"])` → selected `["s","l"]`; `fillForm` select by label | fails at the first label |
| `a missing option lists the options, none for a secret` | catch `select("#many","Purple")`: message has `"Option 1" (value "o1")` and `and 4 more`, not `o11`; catch `select("#password-hint","zzz")`: message has `zzz`, not `alpha` | fails on the list |
| `evaluate runs a string with top-level await` | `await fetch(location.href).then(r => r.status)` → 200; `const r = await fetch(location.href); r.text()` contains `<select` (promise as last value); `(await fetch(location.href)).status` → 200; `({ a: await 1 })` → `{a:1}`; `await 1; (a, b) => a + b` with `args: [2,3]` → 5; `const twice = await 1; twice` two times; rejects `await 1;\nthrow new Error('boom')` with `boom`; rejects `return await 1` with `not a function body` | fails at the first call |
| `a SyntaxError that the code throws runs the code once` | rejects `window.n = (window.n \|\| 0) + 1; JSON.parse("{")`, then `window.n` → 1; the same with `window.m = …; eval("await 1")` → 1 | passes today: a guard against a second run |

**B. `integration-test/tests/browser/automation/url-waits/url-waits.test.mjs`** (its server serves `/plain` and `/data`):

| Test name | Steps | Without the fix |
|---|---|---|
| `url patterns: waitForURL takes a path and a glob` | `navigateAndWait(base + "/plain?q=1#s")`; each resolves: `"/plain"`, `"/plain?q=1"`, `"/plain#s"`, `"/pl*"`, `"**/plain?q=1#s"`; `"/plain?q=2"` with `timeout: 700` rejects | fails |
| `url patterns: waitForResponse takes a path and a glob` | arm `"/data"`, then `fetch("/data?x=1")` → status 200; the same with `"**/data"` (fetch `/data`) | fails |
| `url patterns: an exact URL with * still matches` | arm `base + "/data?q=*"`, fetch `/data?q=*` → that URL | passes today: a guard |
| `url patterns: a timeout names the pattern and not a page URL` | on `/plain?secret=abc`: `waitForURL("/nope", {timeout:700})` message has `"/nope"` and `path`, not `secret` and not `base`; `waitForResponse("**/nope", {timeout:1500})` with a fetch of `/data` meanwhile: has `glob`, `did not match`, not `base` | fails |

**C. `integration-test/tests/browser/automation/observe/routes.test.mjs`**:

| Test name | Steps | Without the fix |
|---|---|---|
| `a route takes a path, and unroute removes it` | `route("/api", { body: "mock" })`; `POST` answers `mock`, server hits 0; `unroute("/api")`; answers `real` | fails (the server answers) |

Run each with `npm run test:ui -- --area browser/automation/<module> --test "<name part>"`, plus the existing
`select chooses one or several native options` (`input`), `waits end: a response wait` and `a matching URL` (`url-waits`).

### 11. Live smoke (dev app)

`window.screen.evaluate("await 1")`; a board's `evaluate("await 1")` (not tried in this investigation); a
`fillForm` select by label.

## Concerns

| # | Concern | Decision |
|---|---|---|
| 1 | An exact URL with a literal `*` (`…/search?q=*`, `**`), or with `\*` / `\\`, is now also a glob. A wait can resolve on an earlier URL that matches the glob (`…?q=abc`). | Accept (the epic's rule). `\*` pins the asterisk. |
| 2 | Routes: a URL equal to the pattern text now matches also where the glob did not (only patterns with `\`). A route string that starts with `/` matched no URL before and is now active. | Accept: that is the feature; the first case needs a URL with `\`. |
| 3 | A path pattern matches **any host**, third-party requests included. | Accept; the guides say: use a glob with the host to pin it. |
| 4 | A path pattern without `?` ignores the query; a full URL string still needs the exact query. | As designed; in the help. |
| 5 | The URL is compared as Chromium writes it (percent-encoded). Response and route URLs have no `#` part, so a `#` path pattern matches only in `waitForURL`. | Same as today for exact strings; no code. |
| 6 | `Network request failed for <url>` (a response wait whose matching request fails) holds a page URL. It is not a timeout error. | Unchanged. |
| 7 | Other glob code: site-extension `requestRules` (implicit trailing `*`, `||host^`), board `browserUrlMasks` (case-insensitive, `*` crosses `/`), search excludes (picomatch), tsconfig globs. | Other grammars and stored contracts; not shared. One sentence in the routing guide. |
| 8 | Wait patterns have no length limit; a pattern with many `**` can backtrack in main, as a route or a user regex can. | Accept; a limit would refuse long exact URLs that work today. |
| 9 | What a code string with `await` still does differently: `await(x)` / `await [x]` as the first use compiles, so it is not run again (`await is not defined`, with a hint); `{ a: await x }` is a block and gives the value of `x` (as `{a: 1}` gives 1 today); `{a: await x, b: 2}` is a `SyntaxError`; no `return`; `await` inside a non-async function stays an error. | List in the guide briefly; the hints cover the first and `return`. |
| 10 | `const` / `let` made by an `await` string stay in the page: a later `await` string may declare them again, a plain string fails with `already been declared` (as two plain strings do today). | Accept (console semantics). |
| 11 | A rejected promise as the last value of an `await` string is reported to the caller and also as an unhandled rejection of the page. | Accept; a second protocol step cannot avoid it. |
| 12 | `evaluateInTarget` is also used by the site-extension loader and the page-model remote. | Their strings compile, or fail the same way in `replMode`; no option needed. |
| 13 | `disabled` options can still be selected (Playwright refuses). | Unchanged: a result that works today stays. |
| 14 | `window.persephone` does not change. | No `BOARD_BRIDGE_VERSION` bump. |
| 15 | An option with an empty label and a value that is not empty is selected by `""` when no value is `""`. | As Playwright; harmless. |

## Test results

Run with `npm run test:ui -- --area browser/automation/<module> --test "<name>" --with virtual-desktop --desktop 2`
(the new module `select-evaluate` without `--test`: it holds only these four tests). 2026-12-26.

| Test | Before the fix | After |
|---|---|---|
| `select takes an option's label after its value` | failed: `No option with value "Blue color".` | passed |
| `a missing option lists the options, none for a secret` | failed: no list, old text | passed |
| `evaluate runs a string with top-level await` | failed: `await is only valid in async functions …` | passed |
| `a SyntaxError that the code throws runs the code once` | passed (guard) | passed |
| `url patterns: waitForURL takes a path and a glob` | failed: timeout on `"/plain"` | passed |
| `url patterns: waitForResponse takes a path and a glob` | failed: timeout | passed |
| `url patterns: a path pattern skips data: and blob: URLs` | failed: timeout | passed |
| `url patterns: an exact URL with * still matches` | passed (guard) | passed |
| `url patterns: a timeout names the pattern and not a page URL` | failed: no pattern in the message | passed |
| `a route takes a path, and unroute removes it` | failed: the server answered | passed |

Existing tests run by name after the fix, all passed, 0 skipped: `select chooses` (1), `fillForm` (2),
`waits end: a response wait` (2), `a matching` (2), `waitForURL matches` (1), `waitForResponse` (3).

`npm run typecheck`, `npm run lint` and `npm run guides:check` pass.

Live smoke in the dev app (own Incognito page on a loopback server, and a throwaway `.rest.json` file in the REST
Client board): `window.screen.evaluate("await 1")` gives 1; on the board `evaluate("await 1")` gives 1, a `const`
declared by one `await` string is declared again by the next, and code that throws its own `SyntaxError` ran once;
`fillForm` selected by label; a page with `script-src 'none'` runs an `await` string; the three hints and both
timeout messages read as designed.

Differences from the plan: the `\*` in the `waitForResponse` help and in the `BrowserUrlPattern` comment is written so
that the reader sees one backslash; `secret-field.ts` also has a row in `key-files/automation-mcp.md` as planned.
One UI test was added to the plan (`data:` and `blob:` URLs). The `snapshot.ts` follow-up of part A is open: it is
the epic owner's edit.

## Acceptance criteria

- [x] `select` and `fillForm` take a value or a label; an equal value wins; duplicate values, `multiple`, `optgroup` and the empty value work as before.
- [x] A missing option lists up to 10 options and the number left; a secret-like control lists none.
- [x] `looksLikeSecretField` owns the hint; the `snapshot.ts` follow-up is applied after US-2661. (The function exists and `select` uses it; the `snapshot.ts` edit is open.)
- [x] `waitForResponse`, `waitForURL` and `route` take exact URL, glob, `/path` and regex by one function; an exact URL that matched before still matches.
- [x] Timeout errors of `waitForResponse` and `waitForURL` name the pattern, its form and the comparison, and hold no URL of the page.
- [x] `evaluate` runs a string with top-level `await` and awaits its last value; a string that compiles never runs twice.
- [x] Member lines, helps, `.d.ts` (and `assets/editor-types/`), guides and developer docs state the rules.
- [x] New UI tests seen failing, then passing; `npm run typecheck` and `npm run lint` pass.

## Files changed

| File | Change |
|---|---|
| `src/renderer/automation/secret-field.ts` | new: secret-field hint |
| `src/renderer/automation/forms.ts` | value-then-label, error list |
| `src/renderer/automation/snapshot.ts` | follow-up only, after US-2661 |
| `src/main/cdp/url-pattern.ts` | one string rule, path form, description |
| `src/main/cdp/cdp-request-routes.ts` | options, error text |
| `src/main/cdp/cdp-waits.ts` | timeout message |
| `src/main/cdp/cdp-navigation-wait.ts` | timeout message |
| `src/renderer/automation/queries.ts` | top-level await, error hints |
| `src/renderer/automation/navigation.ts` | comment only |
| `src/renderer/scripting/ai-vision/browser-automation-members.ts` | lines and helps |
| `src/renderer/scripting/api-wrapper/browser/browser-editor-facade-definitions.ts` | `waitForURL`, `route` |
| `src/renderer/api/types/{automation,browser-editor,board-editor,window}.d.ts`, `assets/editor-types/` | comments |
| `assets/guides/agents/{browser-waits,browser-request-routing,browser-automation}.md`, `web-app-tests/call-boundary-and-examples.md`, `assets/guides/whats-new.md` | rules |
| `doc/architecture/browser/automation.md`, `doc/architecture/key-files/automation-mcp.md` | rules, key files |
| `integration-test/…` (section 10) | tests and one fixture |

## Files that need no change

- `src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts` (passes patterns through), `AutomationSurface.ts`,
  `test-run/BrowserRequestRoutes.ts`, `CdpSession.ts`, `src/ipc/browser-ipc.ts`
- `src/main/cdp/cdp-navigation-tracker.ts`, `cdp-pending-wait.ts`, `cdp-service.ts`
- `src/renderer/automation/wait-for-function.ts`, `page-scripts.ts`, `selector-execution.ts`, `locator.ts`, `ref.ts`
- `src/renderer/scripting/ai-vision/call-options.ts` (no new option)
- `src/shared/site-extension-request-rules.ts`
