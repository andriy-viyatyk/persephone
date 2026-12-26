# US-2557: "Copy as cURL (cmd)" is safe to paste

Epic: [EPIC-272](../../epics/EPIC-272.md). Finding: BRD-B9 ([13-bundled-boards.md](../../reviews/code-review-2026-12-24/13-bundled-boards.md)).

## Goal

A pasted "Copy as cURL (cmd)" command sends exactly the request and runs nothing else. A request that `cmd` cannot carry is not copied, and the user
is told.

## Background

- `assets/boards/rest-client/src/request-copy.js`, `serializeAsCurlCmd`: `"` becomes `\"`, nothing else is escaped, `method` is copied bare.
  For `cmd.exe` the `\"` still ends the quoted part.
- The copy menu (`createCopyMenu`, same file) already shows a thrown `Error.message` with `persephone.notify`. The agent method `copyAs`
  (`ai-vision-model.js`) calls the same serializers, so it throws the same errors.
- The board imports cURL text in `request-parser.js` (`parseCurl`): paste into the URL field (`request-builder.js`). The app has its own copy in
  `src/renderer/core/utils/curl-parser.ts` (Open with `Ctrl+O`, video source).

### What was measured

Windows 11, system `curl.exe` 8.23.0 (Unicode build), ANSI code page 1252, OEM 437, a Node server on 127.0.0.1 that records method, headers and
body bytes. Three ways to reach `cmd.exe`:

- **typed**: `cmd /d /q`, the command on stdin (command-line mode; what the test does);
- **console**: `cmd /d /q` with its own windowless console, the command written into the console input buffer as key events
  (`WriteConsoleInputW`, a line break as Enter). This is what a paste does in the console host; no real clipboard paste and no Windows Terminal
  were measured;
- **batch** (`.cmd` file) and **/v:on** (delayed expansion). Not targets; checked so that nothing can run there either.

Body `{"u":"http://a/?x=1&echo MARKER"}` with today's code, typed: the server receives `{"u":"http://a/?x=1`, and `cmd` runs `echo MARKER\"}"` as a
second command (it prints `MARKER\"}"`).

| Value (body unless noted) | Today | With the new function (typed and console) |
|---|---|---|
| `& \| < > ( ) ^ !`, single quotes | exact while no `"` precedes them | exact |
| odd number of `"` then `& echo …` | **second command runs** (also batch, /v:on) | exact |
| backslash before `"`, at the end, `\n`, `\\` as text | broken (`a\` arrives as `a"`) | exact |
| `%PATH%`, `%PATH:~0,3%`, `%OS%`, `%=ExitCode%` | expanded: local values are sent to the server | exact |
| `%`, `%%`, `%%%&`, `%PA^TH%` | exact | exact |
| LF, several empty lines, leading and trailing LF, line ending in `^` | body cut at the first line; **a later line `echo …` runs** | exact |
| leading and trailing spaces (body) | exact | exact (in a header value HTTP drops them) |
| `é € ї 漢 😀`, U+0085, U+2028, U+202E, U+FEFF, U+00A0, smart and full-width quotes | | console: exact, sent as UTF-8. Typed: see below |
| `@file` as body (`--data-raw`) | exact (not read as a file) | exact |
| CR, CRLF | console: CR is Enter, **the rest of the value runs as a command** | refused |
| TAB | console: **file name completion inserts names from the current folder** into the body (typed: exact) | refused |
| Esc | console: discards the typed line; the rest of the value becomes further arguments | refused |
| Backspace, DEL | console: deletes characters | refused |
| Ctrl+Z (0x1A), NUL | the input line ends there | refused |
| one line over 8190 characters | **the rest of the line runs as new commands** (typed; no metacharacter needed). The console drops the extra characters | split with `^` + line break |
| command line for curl over 32767 characters | `cmd`: "The system cannot execute the specified program" | refused (limit 32000) |
| `[1-3]{a,b}` in the URL | curl expands it | exact with `-g` |
| header with an empty value | `Name:` makes curl remove the header | exact with `Name;` |
| header name `@file` | **curl sends the lines of the local file as headers** | refused |
| URL `@file` | **curl reads the URLs from the local file** | refused |
| URL starting with `-` | curl reads it as an option (`-K` reads a config file) | refused |
| method with `&` and so on | runs (copied bare) | exact |
| LF in the URL, method or a header | | refused (curl would send a broken request) |
| space, `"` or `&` in a URL | curl rejects spaces: "URL rejected" | unchanged (curl's rule) |

The other control characters tried (0x01-0x07, 0x0B-0x10, 0x15-0x19, 0x1C, 0x1D, without those above) arrived unchanged in the console; they are refused with the others (one simple rule).

**Code pages.** Typed input from a pipe is decoded with the console code page. Under `chcp 65001` `cmd` does not decode multi-byte characters from a
pipe (they arrive as U+FFFD); UTF-8 bytes under 437 arrive as mojibake. A batch file under `chcp 65001` is exact. Console input is Unicode, and
curl received and sent `é € ї 漢 😀` exactly (measured). So the test compares ASCII only. **Read, not measured:** an older system `curl.exe` without
the Unicode build converts its arguments to the ANSI code page; characters outside it are lost, and best-fit can turn a full-width quote into `"`,
which adds curl arguments (nothing runs in `cmd`).

**Batch file** (new function): no command runs (random strings of `% " ^ \ & | < > ( ) ! : ~ =`, space and line break: 300 values in `.cmd`, 600
typed, 300 with /v:on). `cmd` removes `%` characters and the text between some pairs, and after `\%` two arguments can merge. The obvious form
`^%` is **not** safe there (179 of 600 random values broke the quoting): that is why no `^` stands before a `%`.

**/v:on:** nothing runs. A value that holds `!` loses its `^` characters, and `!name!` expands.

**PowerShell** is not a target (the menu says cmd). Read, not measured: PowerShell evaluates `$( )` inside the quoted arguments, today and after
this task; no `cmd` escaping can prevent it.

### Differences from the epic design

1. `cmd` cannot carry more than a CR and NUL: also TAB, Esc, Backspace, Ctrl+Z and DEL (console). CR is not only lost: it runs the rest.
2. A line limit of 8190 characters is a second way to run a part of the body, so long lines must be split.
3. Byte-for-byte proof over typed input is possible for ASCII only.

## Implementation plan

Do this after US-2555 (it adds REST Client lang keys and `tests/boards/rest-client/helpers.mjs`; it does not change the three source files here).

### 1. [x] `assets/boards/rest-client/src/request-copy.js`: the quoting

Add above `getEnabledHeaders`; the `t` import is already there.

```js
// cmd.exe reads at most 8190 characters of one line and runs the rest as new commands.
const CMD_LINE_LIMIT = 8000;
const CMD_LINE_MAX = 8190;
// Windows starts no process with a command line over 32767 characters.
const CMD_ARGS_LIMIT = 32000;

/**
 * One argument of a command that is pasted into cmd.exe. Two programs read it, so it is quoted twice, inside out.
 *
 * 1. curl splits its command line by the rules of the C runtime: the argument stands in "...", a quote is \",
 *    and backslashes are doubled only where a quote follows them (also the closing one).
 * 2. cmd.exe reads the line first. ^ before every special character, the quotes too, so cmd never enters its
 *    quoted mode, where ^ does nothing and a quote of the value would end the mode and let the rest run as a
 *    command. A line break is ^ + two line breaks. A % is left as it is, and the character after it gets a ^: no
 *    text between two % is then the name of a variable. No ^ stands before a %, so a batch file, which removes
 *    single % characters, cannot strip a ^ from the character it protects.
 */
function quoteCmdArgument(value) {
    const argument = `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, "$&$&")}"`;
    let quoted = "";
    let afterPercent = false;
    for (const character of argument) {
        if (character === "\n") quoted += "^\n\n";
        else if (character === "%") quoted += "%";
        else if (afterPercent || "^&|<>()!\"".includes(character)) quoted += `^${character}`;
        else quoted += character;
        afterPercent = character === "%";
    }
    return quoted;
}

// Continues a long line with ^ + line break, which cmd removes. The first character of the next line is escaped
// by that ^, so it loses its own. No break before a %: see quoteCmdArgument.
function wrapCmdLines(command) {
    let wrapped = "";
    let length = 0;
    for (const token of command.match(/\^\n\n|\^?\n|\^?[^\n]/gu)) {
        if (token.endsWith("\n")) { wrapped += token; length = 0; continue; }
        if (length + token.length > CMD_LINE_LIMIT && token !== "%") {
            const character = token.startsWith("^") && token.length > 1 ? token.slice(1) : token;
            wrapped += `^\n${character}`;
            length = character.length;
            continue;
        }
        wrapped += token;
        length += token.length;
        if (length > CMD_LINE_MAX) throw new Error(t("errors.copyCmdTooLong"));
    }
    return wrapped;
}
```

If lint reports `no-control-regex` on the check in step 2, disable it for that line with the reason.

### 2. [x] Same file: the two cURL serializers

Before:

```js
parts.push(`"${request.url.replace(/"/g, '\\"')}"`);
if (request.method !== "GET" || body) parts.push(`-X ${request.method}`);
for (const header of headers) {
    const value = `${header.key}: ${header.value}`.replace(/"/g, '\\"');
    parts.push(`-H "${value}"`);
}
if (body) parts.push(`--data-raw "${body.replace(/"/g, '\\"')}"`);
return parts.join(" ^\n  ");
```

After:

```js
// A tab or a carriage return can stand only between the tokens of valid JSON, where any whitespace means the same.
function plainJsonWhitespace(body) {
    if (!body || !/[\t\r]/.test(body)) return body;
    try { JSON.parse(body); } catch { return body; }
    return body.replace(/\r\n?/g, "\n").replace(/\t/g, "  ");
}

export function serializeAsCurlCmd(request) {
    const headers = getEnabledHeaders(request);
    const body = plainJsonWhitespace(getBodyString(request));
    // Typed or pasted, these act as keys (Enter, Tab completion, Esc, Backspace) or end the input.
    const lines = [request.url, request.method, ...headers.flatMap(header => [header.key, header.value])];
    if ([...lines, body ?? ""].some(value => /[\x00-\x09\x0b-\x1f\x7f]/.test(value))
        || lines.some(value => value.includes("\n"))) {
        throw new Error(t("errors.copyCmdControlChar"));
    }
    // curl reads these as an option or as the name of a local file to read.
    if (/^[-@]/.test(request.url) || headers.some(header => header.key.startsWith("@"))) {
        throw new Error(t("errors.copyCmdFileOrOption"));
    }
    const values = [request.url];
    const parts = ["curl", quoteCmdArgument(request.url)];
    // Without -g, curl expands [1-3] and {a,b} in the address.
    if (/[[\]{}]/.test(request.url)) parts.push("-g");
    if (request.method !== "GET" || body) {
        parts.push(`-X ${quoteCmdArgument(request.method)}`);
        values.push(request.method);
    }
    for (const header of headers) {
        // "Name:" removes a header in curl; "Name;" sends it empty.
        const line = header.value.trim() ? `${header.key}: ${header.value}` : `${header.key};`;
        parts.push(`-H ${quoteCmdArgument(line)}`);
        values.push(line);
    }
    if (body) {
        parts.push(`--data-raw ${quoteCmdArgument(body)}`);
        values.push(body);
    }
    // What curl gets: the values, a backslash for each quote, and a few characters around each.
    const size = values.reduce((sum, value) => sum + value.length + (value.match(/["\\]/g)?.length ?? 0) + 16, 0);
    if (size > CMD_ARGS_LIMIT) throw new Error(t("errors.copyCmdTooLong"));
    return wrapCmdLines(parts.join(" ^\n  "));
}
```

`serializeAsCurlBash`: one helper for the URL, method, headers and body, so the method is quoted too.

```js
const quoteBash = value => `'${value.replace(/'/g, "'\\''")}'`;
// parts.push(quoteBash(request.url));
// parts.push(`-X ${quoteBash(request.method)}`);
// parts.push(`-H ${quoteBash(`${header.key}: ${header.value}`)}`);
// parts.push(`--data-raw ${quoteBash(body)}`);
```

Example of the new `cmd` output (URL `http://h/p?a=1&b=2`, header `X-A: 100%`, a three-line JSON body):

```
curl ^
  ^"http://h/p?a=1^&b=2^" ^
  -X ^"POST^" ^
  -H ^"X-A: 100%^" ^
  --data-raw ^"{^

  \^"q\^": \^"a^&b\^"^

}^"
```

### 3. [x] `assets/boards/rest-client/lang/*.json` (all 18)

`en.json`, after `errors.copyRequest`; translate the same three keys in the other 17 files.

| Key | English |
|---|---|
| `errors.copyCmdControlChar` | `Cannot copy as cURL (cmd): the request contains a tab, a carriage return or another control character, or a line break outside the body. cmd would read it as a key press.` |
| `errors.copyCmdTooLong` | `Cannot copy as cURL (cmd): the request is too long for a Windows command line.` |
| `errors.copyCmdFileOrOption` | `Cannot copy as cURL (cmd): curl would read a URL that starts with - or @, or a header name that starts with @, as an option or a local file.` |

### 4. [x] `assets/boards/rest-client/src/request-parser.js`: read the new format

Today's parser replaces only `^\n`, `^"` and `^^`. On the new output it leaves `^&`, `^(` and so on in the values, turns a body line break into a
space, and drops an empty header written as `Name;`. Today's output has none of these, so the import of our own command would get worse.

In `parseCurl`, before:

```js
const normalized = text
    .replace(/\^\n/g, " ")
    .replace(/\\\n/g, " ")
    .replace(/\^"/g, '"')
    .replace(/\^\^/g, "^");
```

After (a command whose first argument starts with `^"` is the `cmd` form; everything else is read as before):

```js
const normalized = /^curl\s+(\^\r?\n\s*)?\^"/i.test(text)
    // Read as cmd.exe does: ^ + 2 line breaks is a line break, ^ + 1 continues the line, ^x is x.
    ? text.replace(/\r\n/g, "\n").replace(/\^(\n\n|\n([\s\S])|[\s\S])/g,
        (_, rest, first) => rest === "\n\n" ? "\n" : first ?? rest)
    : text
        .replace(/\^\n/g, " ")
        .replace(/\\\n/g, " ")
        .replace(/\^"/g, '"')
        .replace(/\^\^/g, "^");
```

And in the `-H` branch, before `if (colonIndex > 0)`:

```js
if (colonIndex < 0 && header.endsWith(";")) headers.push({ key: header.slice(0, -1).trim(), value: "", enabled: true });
```

Checked with the real parser plus this change: method, URL, headers and body come back for the outputs of the test, the injection body, a long
split body and a GET, also with CRLF line ends. The tokenizer still drops a backslash that is not before a quote (`\n` inside a JSON string reads
as `n`), the same as for today's output; that belongs to BRD-B11.

### 5. [x] `src/renderer/core/utils/curl-parser.ts`: the same two changes

The app's copy of the parser has the same `normalized` expression and `-H` branch, and reads today's `cmd` output (`Ctrl+O`, video source). Without
this change a copied command with `&` in its URL would no longer open there. Apply step 4 unchanged; no other change (BRD-4 merges the two).

### 6. [x] `assets/boards/rest-client/guides/index.md` (the paragraph that names `copyAs`)

Add: "`copyAs("curl-cmd")` throws when `cmd.exe` cannot carry the request (control characters, a length over the Windows limit, a URL or header
name that curl would read as an option or a file)."

### 7. [x] Test: `integration-test/tests/boards/rest-client/copy-as.test.mjs` (new)

No change to the suite or its helpers. `requires: ["windows"]` skips it elsewhere. The clipboard stand-in replaces `electron.clipboard.writeText` in
main, which `persephone.clipboard.writeText` reaches (`board-host/rpc/app.ts` → `system-clipboard.ts`), so the real clipboard is never written.
`request`, `collectionText`, `openRestClient`, `waitForRestClient`, `closePage` come from `./helpers.mjs` (US-2555).

```js
import { spawn, execFile } from "node:child_process";
import { access, mkdir, rm } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { installClipboardStandIn, lastWrite, removeClipboardStandIn } from "../../helpers/clipboard-stand-in.mjs";
import { closePage, collectionText, openRestClient, request, waitForRestClient } from "./helpers.mjs";

const collectionPath = "boards/rest-client/copy-as.rest.json";
const COPY_CMD = '.request-copy-menu [role="menuitem"]:nth-of-type(2)';
const MARKER = "us2557-ran.txt";
const RUN = `echo us2557>${MARKER}`;
const BODY = [
    "{",
    `  "u": "http://a/?x=1&${RUN}",`,
    `  "q": "say \\"hi\\" & ${RUN} | <x> ^ (y) !z!",`,
    '  "p": "100% %PATH% %OS:~0,3% %%",',
    "",
    RUN,
    "}",
].join("\n");
const HEADERS = [
    ["Content-Type", "application/json"],
    ["X-Quote", `a "b" & ${RUN} %PATH%`],
    ["X-Empty", ""],
];
const asHeaders = (list) => list.map(([key, value]) => ({ key, value, enabled: true }));

async function loopback() {
    const received = [];
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on("data", (chunk) => chunks.push(chunk));
        req.on("end", () => {
            received.push({ method: req.method, url: req.url, raw: req.rawHeaders, body: Buffer.concat(chunks).toString("utf8") });
            res.end("ok");
        });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    return {
        received,
        origin: `http://127.0.0.1:${server.address().port}`,
        close: () => { server.closeAllConnections(); server.close(); },
    };
}

/** Its own cmd.exe in command-line mode; the copied text is its typed input. */
function typeIntoCmd(command, cwd) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/proxy|^path$/i.test(key)));
    const system = path.join(process.env.SystemRoot, "System32");
    // The system curl, and no .curlrc of the user.
    Object.assign(env, { Path: system, CURL_HOME: cwd, HOME: cwd, USERPROFILE: cwd, APPDATA: cwd });
    return new Promise((resolve, reject) => {
        const child = spawn(path.join(system, "cmd.exe"), ["/d", "/q"], { cwd, env, windowsHide: true, stdio: ["pipe", "ignore", "ignore"] });
        const timer = setTimeout(() => {
            execFile(path.join(system, "taskkill.exe"), ["/pid", String(child.pid), "/t", "/f"]);
            reject(new Error("cmd did not finish"));
        }, 20000);
        child.on("error", reject);
        child.on("close", () => { clearTimeout(timer); resolve(); });
        child.stdin.end(`${command.replace(/\n/g, "\r\n")}\r\nexit\r\n`);
    });
}

async function copyAsCmd(ctx, editor) {
    await editor.click('[data-name="request-copy-as"]');
    await editor.click(COPY_CMD);
}
```

Tests (each: `installClipboardStandIn` before the click; in `finally` `closePage`, `removeClipboardStandIn`, server close):

1. **"a copied cmd command sends the request and runs nothing else"**
   - Start `loopback()`. Make `path.join(path.dirname(ctx.fixture(collectionPath)), "copy-as-run")` empty (`rm`, `mkdir`).
   - Write a collection with `us2557-a` (`POST`, `${origin}/p?a=1&b=%PATH%&c=[1]`, `headers: asHeaders(HEADERS)`, `body: BODY`, `raw`, `json`) and
     `us2557-b` (`GET`, `${origin}/empty`). Open it, `editor = ctx.handle(ctx.app.pages[pageId].editor)`.
   - `copyAsCmd`; `const copied = await ctx.waitFor((c) => lastWrite(c), Boolean)`; `await typeIntoCmd(copied.text, folder)`.
   - Assert, in this order: `access(path.join(folder, MARKER))` rejects; `received.length` is 1; method `POST`; `url` equals
     `/p?a=1&b=%PATH%&c=[1]`; the header pairs of `raw` without `host`, `user-agent`, `accept`, `content-length` equal `HEADERS`; `body` equals
     `BODY`.
   - Import: `await ctx.app.pages[pageId].editor.app.selectRequest("us2557-b")`, wait until the URL field shows `/empty`, then paste the copied text
     without the clipboard:

     ```js
     await editor.evaluate(`() => {
         const data = new DataTransfer();
         data.setData("text", ${JSON.stringify(copied.text)});
         document.querySelector('[data-name="url-input"]').dispatchEvent(
             new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
     }`);
     ```

     Wait for `editor.app.selectedRequest.url` to be the first URL; assert `method`, `url`, `headers` and `body` equal those of `us2557-a`.
2. **"a long body arrives whole"**: body `'ab "c" & d|e %PATH% ^ '` + 100 `f`, 90 lines of it, then 9000 `g` in one line. Copy, run, compare the body;
   one request. In the same test a second request with a valid JSON body with tabs and CRLF: the received body parses to the same value and
   holds neither.
3. **"a request cmd cannot carry is not copied"**: body `a\tb` (plain text). `copyAsCmd`; wait until a `[data-type="notification"]` element of the app window
   contains `Cannot copy as cURL (cmd)` (`ctx.app.window.screen.evaluate`); assert `await lastWrite(ctx)` is `null`.

**On the unfixed code** (the same values were run through today's function by hand, not through this test): test 1 fails at the first assert (the
marker file exists; the server gets no request), test 2 fails (body cut and `%PATH%` expanded), test 3 fails (the text is written, no
notification).

Run: `npm run test:ui -- --area boards/rest-client --test "cmd"`, then `--test "long body"` and `--test "cannot carry"`; record the result here. Then
`npm run typecheck` and `npm run lint`. A paste by hand into a real `cmd` window or Windows Terminal writes the user's clipboard: list it as not run.

## Deviations

- The test reads the copied command in parts (`wholeWrite`, `inMain` slices): a script result is cut at about 20000 characters, so `lastWrite`
  gave a truncated long command.
- The test has its own `closePage` (answers "Don't Save") and waits for `modified` after the paste; `closePage` of `helpers.mjs` left the
  "Unsaved Changes" dialog open.
- `curl-parser.ts` keeps headers in a record, so its `Name;` branch writes `headers[name] = ""`.

## Test results

`integration-test/tests/boards/rest-client/copy-as.test.mjs`, `--area boards/rest-client --test <name> --with virtual-desktop --desktop 2`.

| Test | Unfixed code | Fixed code |
|---|---|---|
| a copied cmd command sends the request and runs nothing else | failed: the marker file exists | passed, 0 skipped |
| a long body arrives whole in a copied cmd command | failed: `%PATH%` expanded, body cut at the first line (run again with the final test) | passed, 0 skipped |
| a request cmd cannot carry is not copied | failed: no notification | passed, 0 skipped |

`npm run typecheck`, `npm run lint`, `npm run guides:check`: exit 0.

**Value table against the final `request-copy.js`** (typed `cmd`, `chcp 65001`, loopback; body, header value, URL, method):

- No marker ran in any case.
- Body: 26 exact, 5 refused (control characters), 1 non-ASCII mojibake (typed pipe, see "Code pages").
- Header value: 18 exact, 12 refused, 2 others: non-ASCII as above, and outer spaces dropped by HTTP.
- URL: 8 exact, 12 refused, 12 rejected by `curl` (space or quote in the URL, its own rule).
- Method: 19 exact, 12 refused, 1 non-ASCII as above.

**Random strings** of `% " ^ \ & | < > ( ) ! : ~ =`, space, line break (with `CMD_LINE_LIMIT` 8000, and 9 to force splits): no command ran and
no error in any run. Typed: 600 + 600 exact. `.cmd`: 167 of 300 and 263 of 300 (limit 9) not exact; `/v:on`: 35 of 300 and 127 of 300 not exact
(both expected: not targets).

**Not run:** console-input delivery (`WriteConsoleInputW`) against the final source, and a paste by hand into a `cmd` window or Windows Terminal.

## Concerns and decisions

- **Tabs and CRLF.** A paste turns a TAB into file name completion and a CR into Enter, and `cmd` has no escape for them. In a body that is
  valid JSON they can stand only between tokens, so they are written as two spaces and LF: the request means the same and is the common case.
  In any other body the copy is refused, because a silent change could break the request. (Decision of the epic's owner agent, in the user's place.)
- **Text is less readable** (`^"` around every argument, `-X ^"POST^"`): the price of never entering quoted mode.
- **Spaces and non-ASCII characters in a URL** are passed as typed: curl rejects a space and sends non-ASCII bytes raw, while the board's Send
  encodes them. Not a quoting matter; unchanged.
- **Found, not fixed here:** `serializeAsCurlBash` has the same `@file` header name, `@file` / `-option` URL and empty header value problems (the
  `cmd` rules above are not applied to bash). The network log's bash command (`network-log-links.ts`) was not checked for them.
- BRD-B10 (multipart and binary bodies are left out) and BRD-B11 are not changed.

## Acceptance criteria

- [ ] A body, header value, URL or method with `& | < > ^ " % !` and line breaks arrives exactly, and nothing else runs.
- [ ] No physical line of the output is over 8190 characters.
- [ ] A request with a control character, over the length limit, or with a URL or header name that curl reads as an option or file is not copied,
      and the user sees why.
- [ ] The board and the app read the new `cmd` output as far as they read the old one.
- [ ] The method is quoted in the bash format.
- [ ] The three new tests, `npm run typecheck` and `npm run lint` pass.

## At epic end

`assets/guides/whats-new.md`, Version 5.0.26, Bug Fixes: "**REST Client's "Copy as cURL (cmd)" is safe to paste.** Quotes, `&`, `%` and line breaks
arrive as they are, and no part of the request can run as a command. A request that cmd cannot send (for example one with a tab) is not copied."

## Files that need no change

`request-builder.js`, `ai-vision-model.js`, `rest-client-model.js`, `request-execution.js`, the fetch serializers, `board-manifest.json`,
`board-bridge-version.ts` (no bridge change), `clipboard-stand-in.mjs`, `run.mjs`, `lib/`, `system-clipboard.ts`, `network-log-links.ts`.

## Files Changed

| File | Change |
|---|---|
| `assets/boards/rest-client/src/request-copy.js` | `quoteCmdArgument`, `wrapCmdLines`, refusals, `-g`, `Name;`; `quoteBash` with the method |
| `assets/boards/rest-client/src/request-parser.js` | read the `cmd` form; `Name;` |
| `src/renderer/core/utils/curl-parser.ts` | the same |
| `assets/boards/rest-client/lang/*.json` (18) | three keys |
| `assets/boards/rest-client/guides/index.md` | `copyAs` can throw |
| `integration-test/tests/boards/rest-client/copy-as.test.mjs` | new |
