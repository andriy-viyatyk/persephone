---
title: "app.ui"
audience: user
summary: "Dialogs, toast notifications, progress indicators, and window highlights."
---

# app.ui

Dialogs, toast notifications, progress indicators, and app-window highlights.

```javascript
const answer = await app.ui.confirm("Save changes?");
if (answer === "Yes") { /* save */ }

app.ui.notify("Done!", "success");
```

## Methods

### confirm(message, options?) → `Promise<string | null>`

Show a confirmation dialog. Returns the clicked button label, or `null` if dismissed.

Options:
- `title?: string` — dialog title (default: `"Confirmation"`)
- `buttons?: string[]` — button labels from left to right (default: `["Yes", "Cancel"]`); give the main action first and Cancel last, as Persephone does
- `defaultButton?: string` — button that has keyboard focus when the dialog opens. Without it, `"Cancel"` has focus,
  then `"No"`, or the only button; with other labels no button has focus, so Enter does nothing. Name a confirming
  button only when what it does can be undone.

```javascript
// Simple yes/no
const answer = await app.ui.confirm("Delete this file?");
if (answer === "Yes") { /* delete */ }

// Custom buttons
const choice = await app.ui.confirm("Save changes?", {
    title: "Unsaved Changes",
    buttons: ["Save", "Discard", "Cancel"]
});
```

### input(message, options?) → `Promise<IInputResult | null>`

Show an input dialog. Returns `{ value, button }`, or `null` if dismissed.

Options:
- `title?: string` — dialog title (default: `"Input"`)
- `value?: string` — initial value (default: `""`)
- `buttons?: string[]` — button labels (default: `["OK", "Cancel"]`)
- `selectAll?: boolean` — select all text on open (default: `false`)

```javascript
const result = await app.ui.input("Enter file name:", {
    value: "untitled.txt",
    selectAll: true
});
if (result) {
    console.log(result.value);   // what user typed
    console.log(result.button);  // "OK"
}
```

### password(options?) → `Promise<string | null>`

Show a password dialog. Returns the entered password, or `null` if dismissed.

Options:
- `mode?: "encrypt" | "decrypt"` — `"encrypt"` shows a confirm field (default: `"decrypt"`)

```javascript
// Ask for password to decrypt
const password = await app.ui.password();

// Ask for new password (with confirmation)
const password = await app.ui.password({ mode: "encrypt" });
```

### textDialog(options) → `Promise<ITextDialogResult | null>`

Show a dialog with a Monaco editor. Useful for displaying large text, error details, or getting multi-line input. Returns `{ text, button }`, or `null` if dismissed.

Options:
- `title?: string` — dialog title (default: `""`)
- `text?: string` — initial text content (default: `""`)
- `buttons?: string[]` — button labels (default: `["OK"]`)
- `readOnly?: boolean` — whether text is read-only (default: `true`)
- `width?: number` — dialog width in pixels
- `height?: number` — dialog height in pixels
- `options?: ITextDialogEditorOptions` — Monaco editor options:
  - `language?: string` — language for syntax highlighting (default: `"plaintext"`)
  - `wordWrap?: "on" | "off" | "wordWrapColumn" | "bounded"` — word wrap mode (default: `"on"`)
  - `minimap?: boolean` — show minimap (default: `false`)
  - `lineNumbers?: "on" | "off" | "relative" | "interval"` — line numbers display (default: `"off"`)

```javascript
// Read-only display (e.g., error details)
await app.ui.textDialog({ title: "Error Details", text: errorStack });

// Editable with syntax highlighting
const result = await app.ui.textDialog({
    title: "Edit SQL",
    text: "SELECT * FROM users",
    readOnly: false,
    buttons: ["Execute", "Cancel"],
    options: { language: "sql" },
});
if (result?.button === "Execute") {
    // use result.text
}

// Large dialog with line numbers
await app.ui.textDialog({
    title: "Log Output",
    text: logContent,
    width: 900,
    height: 600,
    options: { lineNumbers: "on", wordWrap: "off" },
});
```

### showProgress(promise, label?) → `Promise<T>`

Show a blocking overlay with a spinner while a promise is in progress. The overlay appears after a 300ms debounce (so fast operations never show it) and auto-closes when the promise resolves or rejects.

```javascript
// Simple usage — overlay appears if the fetch takes longer than 300ms
const data = await app.ui.showProgress(
    fetch("https://api.example.com/data").then(r => r.json()),
    "Loading data..."
);

// Without label
const result = await app.ui.showProgress(longRunningOperation());
```

### createProgress(label?) → `Promise<IProgressHandle>`

Create a reusable progress handle for multi-step workflows. The handle has an updatable `.label` property and a `.show(promise)` method.

Returns `{ label: string, show(promise): Promise<T> }`.

```javascript
const progress = await app.ui.createProgress("Step 1 of 3...");
await progress.show(stepOne());

progress.label = "Step 2 of 3...";
await progress.show(stepTwo());

progress.label = "Step 3 of 3...";
await progress.show(stepThree());
```

### notifyProgress(label, timeout?) → `void`

Show a brief non-blocking notification for background progress, at the top right like other toasts. It disappears after the timeout (default: 2000 ms).

```javascript
// Brief toast — does not block the UI
app.ui.notifyProgress("Syncing files...");

// Custom timeout in milliseconds
app.ui.notifyProgress("Uploading...", 5000);
```

### addScreenLock() → `Promise<{ release() }>`

Lock the screen at once with an overlay and a spinner. Returns a handle with a `release()` method to remove the lock. Useful when you need to prevent user interaction during a sequence of operations that aren't wrapped in a single promise.

```javascript
const lock = await app.ui.addScreenLock();
try {
    await doSomething();
    await doSomethingElse();
} finally {
    lock.release();
}
```

### highlightElement(selector, text?, options?) → `Promise<IHighlightResult>`

Draw an explanatory highlight over an element in Persephone's own window. The promise resolves
once the overlay has been drawn; it does not wait for the user to dismiss the highlight. The user
can close it with the card's **Close** button or `Esc`, or a script can remove it with
`clearHighlights()`.

```javascript
const result = await app.ui.highlightElement(
    '[data-name="mcp-indicator"]',
    "This shows the MCP server status and opens its request log.",
    { title: "MCP server" },
);
if (!result.found) console.log("The control is not currently visible.");
```

The result includes `id`, `found`, `count`, `highlighted`, and `selector`. A selector that matches
nothing returns `found: false` rather than throwing. Options include `title`, `all`, `scroll`, and
`id`; see the TypeScript definitions for their exact behavior.

### clearHighlights(id?) → `Promise<number>`

Remove one highlight by its `id`, or all highlights when omitted. Returns the number removed.

### notify(message, type?) → `Promise<string | undefined>`

Show a toast notification. Returns `"clicked"` if the user clicks it, or `undefined` if dismissed,
or if a newer toast pushed it out of the full bar.

A new toast is always drawn. Error and persistent toasts stay until closed and are never pushed out;
the newest three of them are drawn, and a line under the stack says how many older ones wait. A
waiting toast comes back when a drawn one is closed. Info, success and warning toasts share the room
that is left (at least one place).

Type: `"info"` (default) · `"success"` · `"warning"` · `"error"`

```javascript
// Fire and forget
app.ui.notify("File saved", "success");
app.ui.notify("Something went wrong", "error");

// Wait for user interaction
const result = await app.ui.notify("Click to open log", "info");
if (result === "clicked") {
    await app.pages.openFile("C:/logs/app.log");
}
```

Through the MCP `call` tool, `ui.notify` returns `{ key, runId }` as soon as the toast is on screen. `key` is the
toast's key in `ui.alerts`; `script.result(runId)` gives `"clicked"`, or `null` when the toast closed without a
click, and answers pending while the toast is up. Scripts, boards and `app.call` get the promise, as above.

## alerts

Read and dismiss the toast notifications held by this renderer window. Scripts use
`app.ui.alerts`; agents using the application object model see the same node as `ui.alerts`.
Use it after an action that may have reported a failure, and before concluding that the operation
succeeded.

### list() → `IAlert[]`

Returns every alert still held by the notification bar in insertion order. `visible: true` marks the
drawn toasts: every info, success or warning toast that is not persistent, and the newest three error
or persistent ones; other returned alerts are held but not drawn. When the bar is full, an older info,
success or warning toast that is not persistent is pushed out, and its `notify()` promise resolves
`undefined`. Each entry has `key`,
`type`, `message`, `createdAt` (milliseconds since the Unix epoch), and `visible`.

For an agent, the text of a notification from a private (Incognito or Tor) page of the user is
replaced, the entry has `hidden: true`, and `closeAll()` keeps it. Your own scripts always see the
text.

### count(type?) → `number`

Count all held alerts, optionally filtering by `"info"`, `"success"`, `"warning"`, or `"error"`.

### close(key) → `boolean`

Dismiss the alert with the given key. Returns `true` when an alert was found, otherwise `false`.
Closing an alert resolves the promise returned by its `app.ui.notify()` call, just as clicking the
toast does.

### closeAll(type?) → `number`

Dismiss every held alert, or only alerts of the requested type, and return the number closed. This
is a user-serving action: use it explicitly to clear notifications, such as errors caused by the
action you just took, rather than merely because the alerts are inconvenient.

```javascript
const alerts = app.ui.alerts.list();
const errors = app.ui.alerts.count("error");
if (errors > 0) {
    app.ui.alerts.closeAll("error");
}
```
