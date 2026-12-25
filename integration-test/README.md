# Integration tests

`npm run test:ui` drives a separate, isolated Persephone through the tests in this folder. It never uses your app
or your data. The full contract is in [UI integration tests](../doc/standards/integration-tests.md). When an agent
may run tests: [Smoke test, not UI tests](../doc/agents-common.md#smoke-test-not-ui-tests).

## Write your first test

A test file is `tests/<area>/<module>/<feature>.test.mjs`. This is
[`tests/core/smoke/file.test.mjs`](tests/core/smoke/file.test.mjs):

```js
import { test } from "../../../lib/context.mjs";

export default test("open fixture text", async (ctx) => {
    await ctx.app.pages.openFile(ctx.fixture("smoke.txt"));
    const content = await ctx.waitFor(
        (activeContext) => activeContext.callText("page.content"),
        (value) => value === "Hello, integration runner!\n",
    );
    ctx.expect(content).toBe("Hello, integration runner!\n");
});
```

- `test(name, run, { requires })` makes one test. A file default-exports one test or an array.
- `ctx.fixture("smoke.txt")` is an isolated copy of `fixtures/smoke.txt`.
- `ctx.app.…` calls the app's call tree. Await every call.
- `ctx.waitFor` polls until the predicate is true. Never sleep for a fixed time.
- The host closes the pages that the test opened.

Put a test in the module that owns its feature. Add `requires: ["launch"]` when it restarts the app or starts a
second instance.

**Declare `alone`.** Modules can run at the same time (`--workers`). A file that uses something the whole computer
shares exports what it is, and then runs on its own: `export const alone = "clipboard";` (also `foreground`,
`native-dialog`, `port-80`, `time`, `virtual-desktop`; see [Workers](../doc/standards/integration-tests.md#workers)).

**Never write a port, `uitest` or `.profile`** in a test, helper or fixture page. Use the constants of
`lib/config.mjs` (`MCP_URL`, `PROFILE_ROOT`, `PROFILE_NAME`, `HTTP_FIXTURE_URL`, `MNEME_PORT`, …); in a fixture page
take the origin from `location`. Discovery refuses the literal.

## Helpers

| Member | Use |
|--------|-----|
| `app` | Stand-in for call paths; `withOptions({ timeout?, maxLength?, dialog? })` binds call options. |
| `root` | Unscoped stand-in (`windows`, `main`, `guides`). |
| `handle(node)` | Return a stand-in from a helper without reading it. |
| `call(path, args, options)` | Call a path; for paths the stand-in cannot express. |
| `callText(path, args, options)` | The exact text of a reply. |
| `set(path, value)` | Assign a writable property. |
| `waitFor(pathOrFn, predicate, options)` | Poll until the predicate matches. |
| `expect(value)`, `expect.poll(fn)`, `expect.rejects(fn, { message, code })` | Assertions. |
| `script(code)` | Run JavaScript in the app. |
| `openBrowser(url, options)` | Open a browser page that is closed after the test. |
| `usePage({ url, title })` | Adopt an existing signed-in browser page. |
| `restartApp(whileStopped)` | Restart the owned app. |
| `launchSecondInstance(args)` | Start a second instance; returns its exit code. |
| `file(relative)` | A path next to the test file. |
| `log(message)` | Note a line in `tests.log`. |
| `fixture(relative)` | A work copy of a file in `fixtures/`. |
| `httpUrl(path)`, `httpsUrl(path)` | URLs of `fixtures/http/` on the local servers. |
| `_getClient()` | The raw MCP client (`rawCall`, `listTools`). |

`test.skip`, `test.only` and `test.fails(name, run, { reason })` change how a test runs. Named `beforeAll`,
`beforeEach`, `afterEach` and `afterAll` exports are file hooks.

## Run

Start `npm start` first. Run one test:

```powershell
npm run test:ui -- --area core/smoke --test "open fixture"
```

| Option | Use |
|--------|-----|
| `--list` | Print the modules and test counts without starting the app. |
| `--area <prefix,...>` | Modules under these paths. |
| `--test <text>` | Tests whose name holds the text. |
| `--workers <n>` | Run modules in up to `n` (1 to 4) test apps at the same time. |
| `--with <tag,...>` | Enable `network`, `mic`, `tor`, `git` or `mneme` tests. |
| `--rerun-failed` | The saved failures: tests that failed or did not run. A saved failure stays until it passes or no longer exists. |
| `--keep-open` | Leave the test app open after a failure. |
| `--open`, `--attach` | Start a retained test instance, then run against it without a reset. |
| `--prod`, `--app <exe>` | Test a production build or an installed app. |
| `--timeout-scale <n>` | Scale all timeouts on a slow machine. The default is 2 with more than one worker. |

A skipped test proves nothing. Add what it requires, such as `--with git`, until the summary shows `0 skipped`.

In a retained app, call paths by hand and close it when you finish:

```powershell
npm run test:ui:call -- page.content --text
npm run test:ui:call -- --close
```

## Reports

- `reports/latest.md`: the result of the last run. Read the failing sections first.
- `reports/screenshots/`: failure screenshots.
- `reports/runs/<run-id>/report.md`: the same result, kept when a later run replaces `latest.md`.
- `reports/runs/<run-id>/<module-id>/`: the logs of one module (`tests.log`, `app-main.log`, `app-console.log`).
