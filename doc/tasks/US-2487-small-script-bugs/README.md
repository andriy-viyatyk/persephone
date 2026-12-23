# US-2487: Small script-run bugs

Epic: [EPIC-261](../../epics/EPIC-261.md). Findings: four items of SCR-B13 in
[07-scripting-agent-surface.md](../../reviews/code-review-2026-12-21/07-scripting-agent-surface.md).

## Goal

A double reload leaves one set of autoload scripts; a script's result appears beside its page after the page
navigated; the MCP request log holds no image data; `app.runAsync` always settles and its worker ends with its window.

## Background

All four were checked in the code and reproduce.

| Rule | Owner |
|---|---|
| One live autoload context: the latest load wins | `AutoloadRunner` |
| Where a script's result goes | `ScriptRunner.runWithResult` |
| What the request log keeps | `src/renderer/api/mcp/request-log.ts` |
| A worker's end | `src/main/worker-host.ts` (reuses `onWebContentsGone`, `src/main/webcontents-lifetime.ts`) |

`pages.layout.requireGroupedText(pageId, suggestedLanguage)`: the first argument is a page id (`findPage` also accepts
an id of an editor the page still holds); the second is the language of the grouped page, used only when it is created.

Other EPIC-261 tasks change `ScriptContext.ts`, `script-engine.ts` and `ai-vision/root.ts`; none is edited here.
`ScriptRunner.ts` may have moved: re-anchor the snippets by their text.

## Implementation plan

### 1. Autoload: the latest load wins

No queue: a `register()` that never settles must not hold back a later reload. **Implement after US-2483:** a
superseded load disposes its context a second time, and until US-2483 removes the global `ui` restore from
`ScriptContext.dispose()`, that would remove the newer context's `ui`.

- [x] `src/renderer/scripting/AutoloadRunner.ts`:

```ts
// before
    private scriptContext: ScriptContext | null = null;
// after
    private scriptContext: ScriptContext | null = null;
    /** Raised by dispose(): a load that started before it is superseded and must leave nothing behind. */
    private generation = 0;

// before
    async loadScripts(): Promise<void> {
        this.dispose();
// after
    async loadScripts(): Promise<void> {
        this.dispose();
        const generation = this.generation;

// before
        await scriptLibrary.prepare();

        // Create shared ScriptContext (no page, no consoleLogs)
        this.scriptContext = new ScriptContext({ origin: "autoload", libraryPath });
// after
        await scriptLibrary.prepare();
        if (generation !== this.generation) return;

        // Create shared ScriptContext (no page, no consoleLogs)
        const context = new ScriptContext({ origin: "autoload", libraryPath });
        this.scriptContext = context;

// in the loop, before
                const mod = this.scriptContext.customRequire(resolvedPath);
…
                        await result;
                    }
                }
// after
                const mod = context.customRequire(resolvedPath);
…
                        await result;
                    }
                }
                if (generation !== this.generation) {
                    context.dispose(); // releases what register() added after it was superseded
                    return;
                }

// catch, before
            const message = errMessage(error);
// after
            if (generation !== this.generation) {
                context.dispose(); // no state change and no notification
                return;
            }
            const message = errMessage(error);

// before
    /** Dispose current context (unsubscribe all events, release resources). */
    dispose(): void {
        this.state.update(s => { s.isLoaded = false; s.needsReload = false; });
// after
    /** Dispose current context (unsubscribe all events, release resources). Supersedes a load in progress. */
    dispose(): void {
        this.generation += 1;
        this.state.update(s => { s.isLoaded = false; s.needsReload = false; });
```

`autoload-service.ts` and `app-startup.ts` need no change.

### 2. ScriptRunner: keep the page id

- [x] `src/renderer/scripting/ScriptRunner.ts`, `runWithResult`:

```ts
// before
        page = currentPage;
        const { result, outputFlags } = await this.executeWithContextAndFlags(script, origin, page, undefined, language);
// after
        page = currentPage;
        // The page's id survives a navigation; the editor and its id do not.
        const pageId = page.page?.id ?? page.id;
        const { result, outputFlags } = await this.executeWithContextAndFlags(script, origin, page, undefined, language);

// before
        } else if (!outputSuppressed && page.id) {
            const groupedModel = pages.layout.requireGroupedText(page.id, textAndLang.language);
// after
        } else if (!outputSuppressed && pageId) {
            const groupedModel = pages.layout.requireGroupedText(pageId, textAndLang.language);
```

Page closed during the run: `findPage(pageId)` finds nothing, exactly as it does today for the dead editor id, so the
output still opens in its own new tab and nothing is lost.

### 3. Request log: size instead of image data

- [x] `src/renderer/api/mcp/request-log.ts`: add

```ts
/** A copy of `value` in which the data of every image block is its size. The input is not changed. */
function withoutImageData(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(withoutImageData);
    if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return value;
    const { mimeType } = value as { mimeType?: unknown };
    const isImage = typeof mimeType === "string" && mimeType.startsWith("image/");
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
        isImage && key === "data" && typeof item === "string"
            ? `[image data: ${Math.round(item.length * 3 / 4 / 1024)} KB]`
            : withoutImageData(item),
    ]));
}
```

```ts
// before
        result: result ?? null,
// after
        result: withoutImageData(result) ?? null,
```

It walks the whole result, so it covers `{ type: "image", data, mimeType }` and a nested `image: { data, mimeType }`.
`logIncomingRequest` receives the object that `mcp-call-rpc.ts` returns to the agent; only the copy is changed.
`McpRequestView` shows `JSON.stringify(entry.result)` and draws no image, so it shows the size text and needs no
change. The `mcp-server-log` page gets the same entry, so it shrinks too.

### 4. Worker host: always settle, end with the window

- [x] `src/main/worker-host.ts`: `import { onWebContentsGone } from "./webcontents-lifetime";`. Also list it in the
  header comment: a worker that exits without a result is an error.

All three default events count. After `did-navigate` (a reload) the renderer that started the worker and its listeners
are gone, so the result has no reader. In-page navigation does not raise `did-navigate`.

```ts
// before
        const cleanup = () => {
            activeWorkers.delete(msg.id);
            worker.terminate();
        };
// after
        let settled = false;
        let stopWatching = (): void => {};
        const cleanup = () => {
            settled = true;
            stopWatching();
            activeWorkers.delete(msg.id);
            void worker.terminate();
        };
        // The window that asked is gone or reloaded: nobody can receive a result.
        stopWatching = onWebContentsGone(event.sender, cleanup);
        const fail = (message: string, stack?: string) => {
            cleanup();
            try {
                event.sender.send(WorkerChannel.error, { id: msg.id, message, stack });
            } catch {
                // Sender may have been destroyed
            }
        };

// before
        worker.on("message", (workerMsg: WorkerHostMessage) => {
            try {
// after
        worker.on("message", (workerMsg: WorkerHostMessage) => {
            if (settled) return;
            try {

// before
        worker.on("error", (err: Error) => {
            cleanup();
            try {
                event.sender.send(WorkerChannel.error, {
                    id: msg.id,
                    message: err.message,
                    stack: err.stack,
                });
            } catch {
                // Sender may have been destroyed
            }
        });
// after
        worker.on("error", (err: Error) => {
            if (!settled) fail(err.message, err.stack);
        });

        // process.exit() in the worker sends neither a result nor an error. Node delivers the messages
        // posted before the exit first, so a normal result has settled by now.
        worker.on("exit", (code: number) => {
            if (!settled) fail(`The worker exited (code ${code}) before it returned a result.`);
        });
```

`src/renderer/scripting/worker/WorkerRunner.ts` needs no change: its error listener rejects, revokes the proxy and
removes the listeners. `src/ipc/main/worker-handlers.ts` needs no change.

### 5. Tests

- [x] New `integration-test/tests/core/scripting/small-script-bugs.test.mjs`. Run once before the fix and once after
  (`npm run test:ui -- --area core/scripting/small-script-bugs`).

```js
import { test } from "../../../lib/context.mjs";
import { closePage } from "../../editors/helpers.mjs";

const REGISTER = `
exports.register = function () {
    globalThis.__us2487.registered += 1;
    app.events.browser.onBookmark.subscribe((event) => {
        if (event.title === "us2487-ping") globalThis.__us2487.hits += 1;
    });
};
`;

// Two clicks in one tick: the second load starts before the first has finished. It may register once or twice.
const RELOAD_TWICE = `() => {
    const button = document.querySelector('[data-name="autoload-reload"]');
    button.click();
    button.click();
}`;

export default [
    test("two quick autoload reloads leave one set of subscriptions", async (ctx) => {
        const library = ctx.fixture("us-2487/library");
        const previous = await ctx.app.settings.get("script-library.path");
        try {
            await ctx.app.fs.mkdir(ctx.fixture("us-2487/library/autoload"));
            await ctx.app.fs.write(ctx.fixture("us-2487/library/autoload/register.js"), REGISTER);
            await ctx.script('globalThis.__us2487 = { registered: 0, hits: 0 }; return "ok";');
            await ctx.app.settings.set("script-library.path", library);
            await ctx.app.window.screen.evaluate(RELOAD_TWICE);
            await ctx.waitFor(
                (active) => active.script("return String(globalThis.__us2487.registered);"),
                (registered) => Number(registered) >= 1,
            );
            // The pause lets a second registration land, so the unfixed code cannot pass by being slow.
            const hits = await ctx.script(
                'await new Promise((resolve) => setTimeout(resolve, 1000)); '
                + 'await app.events.browser.onBookmark.sendAsync({ title: "us2487-ping" }); return String(globalThis.__us2487.hits);');
            ctx.expect(hits).toBe("1"); // unfixed: "2", the first context is never disposed
        } finally {
            await ctx.app.settings.set("script-library.path", previous ?? "");
            // With the old path back, a reload releases the test's subscription.
            await ctx.app.window.screen.evaluate("() => document.querySelector('[data-name=\"autoload-reload\"]').click()");
        }
    }),

    test("the result of a script that navigated its page opens beside that page", async (ctx) => {
        const folder = "us-2487/navigate";
        const script = ctx.fixture(`${folder}/navigate.js`);
        const other = ctx.fixture(`${folder}/other.txt`);
        let pageId;
        let groupedId;
        try {
            await ctx.app.fs.mkdir(ctx.fixture(folder));
            await ctx.app.fs.write(other, "other\n");
            await ctx.app.fs.write(script,
                `await app.pages.navigatePageTo(page.id, ${JSON.stringify(other)});\nreturn "us2487-result";\n`);
            pageId = (await ctx.app.pages.openFile(script)).id;
            ctx.expect(await ctx.app.pages[pageId].runScript()).toBe("us2487-result");
            groupedId = (await ctx.app.pages[pageId].grouped).id;
            // unfixed: the result is in a loose tab, and `grouped` here is a new empty page
            ctx.expect(await ctx.app.pages[groupedId].content).toBe("us2487-result");
        } finally {
            for (const id of [groupedId, pageId]) if (id) await closePage(ctx, id);
        }
    }),

    test("app.runAsync rejects when its worker calls process.exit", async (ctx) => {
        const outcome = await ctx.script(`
            const run = app.runAsync(async () => { process.exit(3); }, null)
                .then(() => "resolved", (error) => error.message);
            const limit = new Promise((resolve) => setTimeout(() => resolve("never settled"), 8000));
            return await Promise.race([run, limit]);
        `);
        ctx.expect(outcome).toContain("exited"); // unfixed: "never settled"
    }),
];
```

On the unfixed code the second test may leave the loose result tab open; the owned test instance is reset by the next
run.

**Not tested:** a worker ending with its window needs a second window and a way to watch a main-process thread; smoke
test it (a worker that appends to a throwaway file in a loop, then reload the window: the file stops growing). The
request log has no case: smoke test by taking a screenshot through `call` and opening the log from the MCP indicator.

**Results before the fix** (2026-12-23, `--area core/scripting --test "<name>"`; all three fail):

| Test | Failure on the unfixed code |
|---|---|
| two quick autoload reloads leave one set of subscriptions | `"2"` instead of `"1"`: the first context is never disposed |
| the result of a script that navigated its page opens beside that page | `""` instead of `"us2487-result"`: `grouped` is a new empty page |
| app.runAsync rejects when its worker calls process.exit | `"never settled"` |

**Results after the fix:** all three passed (2026-12-23). Smoke test: a worker that appends to a file every 100 ms stopped when its window reloaded; after a screenshot through `call` the request log page shows its size and holds no image data. Typecheck, lint and `guides:check` pass.

### 6. Documentation

- [x] `assets/guides/scripting/api/app.md` (`runAsync`) and `assets/guides/scripting/script-library-and-workers.md`
  ("Background Workers"): a worker that exits without a result rejects the promise; closing or reloading the window
  stops the worker.

No developer-doc change. **English UI strings:** none (the worker error is a script error text, not a catalog message).

## Decided limits

1. A `register()` that is superseded and never settles keeps whatever it subscribes after that point until the window
   reloads.
2. A worker blocked in a synchronous native call (`execSync`) ends only when the call returns.
3. A worker does not survive a window reload; its result could not be received anyway.

## Acceptance criteria

- [x] Two reload clicks leave one set of autoload subscriptions.
- [x] A navigated page gets its script's result beside it; a closed page's result still opens in a new tab.
- [x] The request log holds no image data, and the agent still receives the image.
- [x] `process.exit()` in a worker rejects `app.runAsync`; a closed or reloaded window stops its workers.
- [x] The three tests fail before and pass after.

## Files changed

| File | Change |
|---|---|
| `src/renderer/scripting/AutoloadRunner.ts` | latest load wins |
| `src/renderer/scripting/ScriptRunner.ts` | page id kept from the start |
| `src/renderer/api/mcp/request-log.ts` | image data replaced by its size |
| `src/main/worker-host.ts` | settle on exit, stop with the window |
| `integration-test/tests/core/scripting/small-script-bugs.test.mjs` | new |
| `assets/guides/scripting/api/app.md`, `assets/guides/scripting/script-library-and-workers.md` | worker end |

**No change:** `WorkerRunner.ts`, `worker-handlers.ts`, `webcontents-lifetime.ts`,
`PagesLayoutModel.ts`, `McpRequestView.ts`, `autoload-service.ts`, `ScriptContext.ts`, `script-engine.ts`,
`ai-vision/root.ts`.
