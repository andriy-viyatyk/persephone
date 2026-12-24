# US-2570: Large files in a TypeScript project; options of a pasted cURL command

**Epic:** [EPIC-275](../../epics/EPIC-275.md) · **Findings:** CORE2-B8, CORE2-B9
([review](../../reviews/code-review-2026-12-24/04-renderer-core.md)) · **Status:** Done

No conflict with the epic's design.

## Goal

A file over the per-file limit does not stop the loading of a TypeScript project. A pasted cURL command with
options that take a value opens the right address with the right method, headers and body.

## Background (verified in the code; both bugs are present)

- `api/ts-project-files.ts` `enumerateProjectFiles`/`tryAdd`: a file over `TS_PROJECT_MAX_JSON_BYTES` or
  `TS_PROJECT_MAX_SOURCE_BYTES` sets `truncated = true`, and `tryAdd` and `walk` return at once when it is set.
- The only consumer is `editors/shared/monaco-project-intellisense.ts` `loadAll`: toast
  `api.tsProjectTruncated` ("loaded {count} files; larger files and extra files were skipped") on the first load.
- `core/utils/curl-parser.ts` `parseCurl`: an unknown option is skipped but not its value, and the first free token
  is the URL. `-d` overwrites `body`. `-u` is unknown.
- Callers of `parseHttpRequest`: `content/parsers.ts` (cURL link) and `editors/video/VideoEditor.ts` `submitUrl`.
- A second parser exists in the bundled REST Client board: `assets/boards/rest-client/src/request-parser.js`. It is
  plain JavaScript of the board's own frame and cannot import renderer TypeScript. It has the same bugs (only
  `--data-urlencode` is joined). **The board is not changed here**; add a backlog row for it.

## Part A: per-file limit (B8)

Owner: `enumerateProjectFiles` decides what is skipped.

### `src/renderer/api/ts-project-files.ts`

```ts
export interface ProjectFileSet {
    sources: string[];
    jsons: string[];
    /** Root-relative paths of files over the per-file limit; they are not loaded. */
    skipped: string[];
    /** The file-count or total-size limit was reached: loading stopped. */
    truncated: boolean;
}
```

In `enumerateProjectFiles` add `const skipped: string[] = [];`, return it, and change `tryAdd`:

```ts
// before
if (stat.size > (isJson ? TS_PROJECT_MAX_JSON_BYTES : TS_PROJECT_MAX_SOURCE_BYTES)) { truncated = true; return; }

// after
if (stat.size > (isJson ? TS_PROJECT_MAX_JSON_BYTES : TS_PROJECT_MAX_SOURCE_BYTES)) {
    seen.add(key); // `files` of the tsconfig can name it a second time
    skipped.push(relativePosix(project, filePath));
    return;
}
```

The count and total limits keep `truncated = true`.

### `src/renderer/editors/shared/monaco-project-intellisense.ts`

No new message: the existing text is true for both cases. The names follow on a second line (file names need no
translation). Add `const MAX_NAMED_SKIPPED_FILES = 3;` to the constants of the file.

```ts
// before
if (notifyTruncation && set.truncated) {
    const count = loaded.files.size;
    void ui.notify(t("api.tsProjectTruncated", { count }), "warning");
}

// after
if (notifyTruncation && (set.truncated || set.skipped.length > 0)) {
    const message = t("api.tsProjectTruncated", { count: loaded.files.size });
    const names = set.skipped.slice(0, MAX_NAMED_SKIPPED_FILES).join(", ")
        + (set.skipped.length > MAX_NAMED_SKIPPED_FILES ? ", …" : "");
    void ui.notify(names ? `${message}\n${names}` : message, "warning");
}
```

### `assets/guides/agents/boards/files-and-app-access.md`

The line with the limits: a file over the per-file limit is skipped and named; only the file-count and total limits
stop the loading.

## Part B: cURL options (B9)

Owner: `parseCurl` in `src/renderer/core/utils/curl-parser.ts`. The line normalisation (US-2557) and `tokenize` do
not change.

### Option table (top of the cURL section)

```ts
/** curl options that take a value: the value is never the address. */
const CURL_SHORT_VALUE_OPTIONS: Record<string, string> = {
    H: "header", X: "request", d: "data", b: "cookie", u: "user", A: "user-agent", e: "referer",
    o: "output", x: "proxy", U: "proxy-user", m: "max-time", F: "form", T: "upload-file", c: "cookie-jar",
    E: "cert", K: "config", D: "dump-header", w: "write-out", r: "range", C: "continue-at",
    y: "speed-time", Y: "speed-limit", z: "time-cond", P: "ftp-port", Q: "quote", t: "telnet-option",
};
const CURL_LONG_VALUE_OPTIONS = new Set([
    ...Object.values(CURL_SHORT_VALUE_OPTIONS),
    "url", "url-query", "data-raw", "data-binary", "data-ascii", "data-urlencode", "json", "form-string",
    "oauth2-bearer", "connect-timeout", "retry", "retry-delay", "retry-max-time", "max-redirs", "max-filesize",
    "limit-rate", "resolve", "connect-to", "interface", "unix-socket", "noproxy", "dns-servers", "local-port",
    "keepalive-time", "cacert", "capath", "key", "pass", "cert-type", "key-type", "ciphers", "output-dir",
    "stderr", "trace", "trace-ascii",
]);
```

### Token loop (replaces the `while` loop)

```ts
for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.startsWith("--") && token.length > 2) {
        const eq = token.indexOf("=");
        const name = eq < 0 ? token.slice(2) : token.slice(2, eq);
        if (!CURL_LONG_VALUE_OPTIONS.has(name)) apply(name);
        else apply(name, eq < 0 ? tokens[++i] : token.slice(eq + 1));
    } else if (token.startsWith("-") && token.length > 1) {
        // Combined short flags: `-sSLo file`, `-XPOST`, `-ufoo:bar`.
        for (let j = 1; j < token.length; j++) {
            const name = CURL_SHORT_VALUE_OPTIONS[token[j]];
            if (!name) { apply(token[j]); continue; }
            apply(name, token.slice(j + 1) || tokens[++i]);
            break;
        }
    } else {
        candidates.push(token);
    }
}
```

`apply(name, value?)` is a local function with one `switch`. A value option with no value left does nothing.

| name | action |
|------|--------|
| `header` | as today (`Name: value`; `Name;` = empty) |
| `request` | `method = value.toUpperCase()` |
| `url` | `explicitUrl = value` |
| `data`, `data-raw`, `data-binary`, `data-ascii` | `data.push(value)` |
| `data-urlencode` | `data.push(...)`: `name=text` → `name=` + `encodeURIComponent(text)`; `=text` or no `=` → `encodeURIComponent(text)` |
| `json` | `json.push(value)` |
| `cookie` | `cookies.push(value)` only when it holds `=` (without it curl reads a file) |
| `user`, `oauth2-bearer`, `user-agent`, `referer` | remember the value (`referer`: cut a trailing `;auto`) |
| `get`, `G` | `asQuery = true` |
| `head`, `I` | `head = true` |
| all others | nothing |

### After the loop

```ts
const url0 = explicitUrl
    ?? candidates.find((item) => /^[a-z][a-z\d+.-]*:\/\//i.test(item))
    ?? candidates.find((item) => /^(localhost|\[[\da-f:.]+\]|[^\s/:@]+\.[^\s/:@]+)(:\d+)?([/?#]|$)/i.test(item))
    ?? candidates[0];
```

- No URL → `null`, as today.
- `body = json.length ? json.join("") : data.join("&")` (curl joins `-d` with `&`, `--json` with nothing).
- `asQuery` with a body: append it to the URL with `?` or `&`, then `body = ""`.
- Headers that an option implies are added only when no `-H` gave that header (compare names in lower case):
  `Authorization: Basic <base64 of user[:password], UTF-8>` (`user` without `:` gets `:` added;
  `Buffer.from(...).toString("base64")`), `Authorization: Bearer <value>`, `User-Agent`, `Referer`; for `--json`
  `Content-Type: application/json` and `Accept: application/json`; for a body from `-d`
  `Content-Type: application/x-www-form-urlencoded` (curl sends it).
- `Cookie` = `cookies.join("; ")` (replaces a `-H` cookie, as today).
- `method = method || (head ? "HEAD" : asQuery ? "GET" : body ? "POST" : "GET")`.

`-F` and `-T`: the value is consumed; no body is built and the method is not changed, so no empty write request is
sent. `-d @file` stays literal text, as today (no file is read).

## Concerns

- **Credentials.** A pasted command's headers are stored in the pipe descriptor of the session (known small item of
  the review). `-u` now becomes such a header, as `-H "Authorization: …"` already does. No new place stores it, and
  a redirect to another origin drops the header (`shared/http-redirect.ts`). Private pages are not stored.
- **Behaviour change.** A command that gets a header from `-u`, `-A`, `-e` or `-d` has headers, so
  `resolveHttp` (`content/builtin-schemes.ts`) fetches it as content instead of opening the browser (as for `-H`
  today). This is what keeps the method and body of `curl -d a=1 <url>`.
- A body with no `Content-Type` in a command sent to the REST client through `http.request.open` is now marked
  form-urlencoded, which is what curl would send.

## Seams with other tasks

None with US-2565, US-2566, US-2567 or US-2568: `parsers.ts`, `link-utils.ts`, `file-path.ts` and the pipe are not
changed.

## Tests

Run only these: `npm run test:ui -- --area <area> --test "<name part>"`.

### `integration-test/tests/boards/bridge/typescript-project.test.mjs` (new file, area `boards`)

`typescript project: a large JSON file is skipped and named, the rest loads`

1. In a folder inside `bridge/bridge-board` (as `conditional-write.test.mjs` does): `tsconfig.json`
   `{"compilerOptions":{"resolveJsonModule":true}}`, `a-big.json` (600 KB, sorts first), `main.ts` that imports
   `./needed`, `needed.ts`.
2. Trust and open the board; `page.editor.evaluate` calls `window.persephone.registerTypeScriptProject(folder)`.
3. `ctx.app.pages.openFile(main.ts)`; wait for an alert of `ctx.app.ui.alerts.list()` that starts with
   "TypeScript project IntelliSense".
4. Expect "loaded 2 files" and "a-big.json" in it. Close both pages, untrust, delete the folder.

Today: the message says "loaded 0 files".

### `integration-test/tests/core/open-links/curl-commands.test.mjs` (new module, area `core`)

The `/echo` route of the HTTP fixture already returns method, URL, headers and body. Open with
`ctx.script("await app.openRawLink(...)")`, wait for the new page whose content parses as JSON, close it. Use dummy
credentials and a different query marker per case.

| Test | Command (URL = `ctx.httpUrl("/echo?…")`) | Expected | Today |
|------|-------|----------|-------|
| `curl link: -u, -o and two -d reach the address` | `curl -sS -u alice:s3cret -o out.json -d a=1 -d b=2 "URL"` | POST, body `a=1&b=2`, `authorization` = Basic of `alice:s3cret`, form content type | no echo page: `alice:s3cret` is taken as the URL |
| `curl link: combined short flags and value options` | `curl -sSLo out.json -XPUT -A my-agent -e http://ref.example/ -b k=v --max-time 5 --data-urlencode "q=a b&c" URL` | PUT, `user-agent`, `referer`, `cookie`, body `q=a%20b%26c` | `out.json` is taken as the URL |
| `curl link: -G sends the data in the query` | `curl -G -u u:p -d x=1 -d y=2 "URL"` | GET, request URL ends with `&x=1&y=2`, empty body | `u:p` is taken as the URL |

## Files that need no change

- `core/utils/curl-parser.ts` `parseFetch`, `tokenize`; `content/parsers.ts`; `editors/video/VideoEditor.ts`.
- `api/ts-project-registry.ts`, `src/main/board-host/rpc/app.ts`.
- `src/shared/i18n/en/api.ts` and `assets/languages/`: no message changes.
- `assets/boards/rest-client/**`.
- `integration-test/lib/http-fixtures.mjs`.

## Acceptance criteria

- [x] A project with one oversized file loads all other files; the toast names the skipped file.
- [x] The count and total limits still stop the loading.
- [x] The values of the listed options never become the URL; `-sSLo file`, `-XPOST`, `-ufoo:bar` and `--opt=value`
      are read.
- [x] Several `-d` are joined with `&`; `-u` gives a Basic header unless an `Authorization` header is given.
- [x] Commands copied from a browser (bash and cmd form) parse as before.
- [x] `npm run typecheck`, `npm run lint` and the new tests pass.
- [x] No separate live smoke test: the UI tests open the commands and the project in the running test app.

## Files Changed

| File | Change |
|------|--------|
| `src/renderer/api/ts-project-files.ts` | `skipped` list; only count and total limits stop |
| `src/renderer/editors/shared/monaco-project-intellisense.ts` | toast names skipped files |
| `src/renderer/core/utils/curl-parser.ts` | option table, URL choice, data joining, implied headers |
| `assets/guides/agents/boards/files-and-app-access.md` | limits text |
| `doc/tasks/backlog.md` | row: the REST Client board's cURL parser has the same bugs |
| `integration-test/tests/boards/bridge/typescript-project.test.mjs` | new test |
| `integration-test/tests/core/open-links/curl-commands.test.mjs` | new tests |

## Results

| Test | Before the fix | After |
|------|----------------|-------|
| `typescript project: a large JSON file is skipped and named, the rest loads` | failed: "loaded 0 files" | passed |
| `curl link: -u, -o and two -d reach the address` | failed: no echo page | passed |
| `curl link: combined short flags and value options` | failed: no echo page | passed |
| `curl link: -G sends the data in the query` | failed: no echo page | passed |

- `npm run typecheck` exit 0; `npm run lint` exit 0.
- Browser-copied commands (bash and cmd form), `-ufoo:bar` and `--request=DELETE` were checked with a throwaway
  script that calls `parseHttpRequest`.
- The count and total limits are unchanged code; no test reaches them.

Differences from the plan:

- `parseCurl` keeps the normalisation and the `try`; the token loop and the rest moved to `readCurlTokens`, with
  `urlEncodeData` for `--data-urlencode`.
- The TypeScript test removes its folder with retries: the project watcher holds it for a moment after the page
  closes (`EBUSY` otherwise).
