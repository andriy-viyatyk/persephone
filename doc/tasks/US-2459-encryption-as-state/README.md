# US-2459: Encryption is document state

Epic: [EPIC-255](../../epics/EPIC-255.md). Findings: CORE-B3, CORE-B4, refactoring CORE-3 in
[04-renderer-core.md](../../reviews/code-review-2026-12-21/04-renderer-core.md).

## Goal

Lock, unlock, encrypt, change password and remove encryption work on the document in memory, in one step each. Only a
save writes the file. An unlocked document keeps its encryption on every write path of the text host, and Undo cannot
bring cipher text back into it.

## Background

### Order and assumptions

[US-2458](../US-2458-draft-store/README.md) is implemented first. After it:

- `io.markModificationUnsaved()` schedules a draft whose `content()` returns `{ text, password }`; the store encrypts when
  a password is present and never falls back to plain text.
- `PipePair` is gone; `io.setPrimary(pipe)` replaces (and disposes) only the source pipe and re-subscribes the watcher.
- A restored draft of an encrypted document is read as cipher text, so the page comes back **locked**.

[US-2460](../US-2460-source-sync/README.md) is implemented after this task. It takes over the `SerialQueue` added here.
Code below that shows `TextFileIOModel` must be applied on top of US-2458's version of that file: change only what is
listed.

### Today (`src/renderer/editors/content-host/TextFileEncryptionModel.ts`)

| Operation | What it does wrong |
|---|---|
| `encrypt` | writes the file at once; on an unlocked document the pipe still has the old `decrypt` stage, so it writes `ENC_old(ENC_new(text))` and keeps the old stage |
| `encryptWithCurrentPassword` | shows the text read from disk, so unsaved edits are lost |
| `decrypt` | reads the disk, so after a restart the unsaved (draft) text is replaced by the disk version |
| `makeUnencrypted` | writes plain text to the file at once, and hides a failed write |

Also: `TextFileIOModel.saveFile` drops the password on Save As, so an unlocked document is written as plain text; the
`decrypt` stage converts with UTF-8 while the pipe encodes with the file's encoding.

### Undo and line endings

`MonacoBodyView.syncHost` sets `readOnly` first and the value second. On unlock the editor is already writable, so
`MonacoEditorHostView.setValue` uses the undoable `executeEdits`: **Ctrl+Z restores the cipher text**. The same path keeps
the model's line ending, which was derived from the one-line cipher text (CRLF on Windows), so an unlocked LF file is
converted to CRLF by the first edit. A full `editor.setValue` on a change of document kind fixes both.

### Every reader and writer of the encryption state

| Where | Use | Change |
|---|---|---|
| `TextFileModel.encrypted / decrypted / withEncryption` | delegates | none (the getter rule changes inside the submodel) |
| `TextFileModel.changeContent` | writes `state.encrypted` | use `documentKind` |
| `TextFileIOModel.restore`, `onFileChanged`, `saveFile` | write `state.encrypted` / `password` | use `documentKind`; `saveFile` keeps the password |
| `ui/tabs/PageTabView.ts` (icon, `encryptionClick`), `ui/tabs/PageTabsView.ts` | read `encrypted` / `password` | none |
| `editors/shared/editor-menu-items.ts` | Decrypt / Encrypt / Change Password / Make Unencrypted | none |
| `editors/monaco/MonacoBodyView.ts` | `readOnly: !!state.encrypted` | reset the model when the kind changes |
| `editors/grid/GridEditor.ts` | gate on `state.encrypted` | `flushPendingEdits` override (Step 5a) |
| `editors/env-vars/EnvVarsEditor.ts`, `EnvVarsEditorFacade.ts` | locked status, `unlocked` | none |
| `scripting/api-wrapper/TextEditorFacade.ts` | getters and three methods | texts only |
| `api/board-vars/BoardEnvStore.ts` | `decrypt()`, then `saveFile()` | none: decrypt still returns a boolean and the save encrypts |
| `editors/browser/BrowserBookmarks.ts` | `decrypt()`, autosave on `modified` | none |
| `editors/link-editor` | parses `state.content` | none |

### Who can put unlocked text on the disk

| Consumer | Writes | Verdict |
|---|---|---|
| Drafts (US-2458) | cipher text when `password` is set | safe |
| `saveFile`, same file and Save As | cipher text after this task | fixed here |
| `BoardEditorModel.ensureContentPath` | builds its own pipe from the persisted descriptor (no `decrypt` stage): copies the bytes on disk | safe |
| `BoardContentResources` | own pipe from the link | safe |
| `BoardEditorModel.resolveStreamPipe` (`__pipe`) | returns `host.pipe`, serves decrypted bytes to the trusted board in memory | no write by Persephone |
| `HtmlEditor.resourceRoot` / `browserUrl` | return `undefined` when the pipe has a transformer | safe |
| Open with default app, open in browser, drag out, Git diff | use the file on disk or memory | safe |
| Session file `openFiles{n}.json` → `host.editorSettings` | Grid column names, filter values, search text; Link selected category / tag / host name; Env Vars namespace / profile | fixed here (Step 6) |

Known limits (not changed):

- A page the user derives from an unlocked document (Grid export, script output in the grouped page, "open in new tab",
  Compare results) is a plain document with plain drafts.
- A board that hosts the document receives the text and may store it (`persephone.state`, web storage, its own files).
- Bookmarks in an encrypted `.link.json`: the favicon cache holds files named by host name.
- The Compare editor and the File Diff write into the host directly, not through `ContentHostSlot`, and their models are
  writable. A user who types there into a locked document edits its cipher text, as today.
- A file that 5.0.26 or earlier **saved** while unlocked in UTF-16 or a legacy code page got its plain bytes read as
  UTF-8 before encryption; non-ASCII characters were lost then and cannot be recovered.

### Old UTF-16 cipher files

`DecryptTransformer.read` converts the bytes with UTF-8, so a cipher file stored as UTF-16 cannot be unlocked today.
Unlock from memory decrypts `state.content`, which the pipe already decoded, so it opens. The next save writes UTF-8.

### Rescue of a file encrypted twice

The old Change Password wrote the new password inside and the old one outside. With this task the user: unlocks with the
**old** password (the text shown begins with `ENC-v001:`), selects **Make Unencrypted** (the document is now locked, in
memory only), unlocks with the **new** password, saves. No step writes the file before the save.

## Implementation plan

### Step 1: new `src/renderer/editors/content-host/document-state.ts`

The one owner of the snapshot rule and the document kinds; US-2460 uses it too.

```ts
import type { IContentPipe } from "../../api/types/io.pipe";
import { shell } from "../../api/shell";
import { DecryptTransformer } from "../../content/transformers/DecryptTransformer";

/** The two values that say what a document is. It "is still current" when both are unchanged. */
export interface DocumentSnapshot {
    readonly content: string;
    readonly password: string | undefined;
}

export type DocumentKind = "plain" | "locked" | "unlocked";

export function documentKind(content: string, password: string | undefined): DocumentKind {
    if (password !== undefined) return "unlocked";
    return shell.encryption.isEncrypted(content) ? "locked" : "plain";
}

export function takeSnapshot(state: DocumentSnapshot): DocumentSnapshot {
    return { content: state.content, password: state.password };
}

export function isCurrent(snapshot: DocumentSnapshot, state: DocumentSnapshot): boolean {
    return state.content === snapshot.content && state.password === snapshot.password;
}

/** `source` with the cipher stage that `password` asks for. Encrypted documents are UTF-8. */
export function pipeForDocument(source: IContentPipe, password: string | undefined): IContentPipe {
    const pipe = source.clone({ encoding: "utf-8" });
    pipe.removeTransformer("decrypt");
    if (password !== undefined) pipe.addTransformer(new DecryptTransformer(password));
    return pipe;
}
```

### Step 2: `IContentPipe.clone({ encoding })`

`src/renderer/api/types/io.pipe.d.ts`:

```ts
// before
    /** Clone this pipe with same provider and transformers (deep copy). */
    clone(): IContentPipe;
// after
    /** Clone this pipe with same provider and transformers (deep copy). `encoding` replaces the
     *  clone's text encoding. */
    clone(options?: { encoding?: string }): IContentPipe;
```

`src/renderer/content/ContentPipe.ts`:

```ts
    clone(options?: { encoding?: string }): IContentPipe {
        const provider = createProviderFromDescriptor(this.provider.toDescriptor());
        const transformers = this._transformers.map((t) => t.clone());
        return new ContentPipe(provider, transformers, options?.encoding ?? this._encoding);
    }
```

`assets/editor-types/io.pipe.d.ts` is a copy made by `editorTypesPlugin` in `vite.renderer.config.ts` (on build start and
on change in dev). Check that the copy changed and commit both files. The same holds for `text-editor.d.ts` and `ui.d.ts`.

### Step 3: replace `TextFileEncryptionModel.ts` with

```ts
import { t } from "../../../shared/i18n/t";
import { errMessage } from "../../../shared/utils";
import { ui } from "../../api/ui";
import { shell } from "../../api/shell";
import { TEXT_NAVIGATION_TRAIT } from "../base/editor-traits";
import {
    documentKind, isCurrent, pipeForDocument, takeSnapshot,
    type DocumentKind, type DocumentSnapshot,
} from "./document-state";
import type { TextFileModel } from "./TextFileModel";

/** The next document an operation computed. `edited` marks it modified; lock and unlock do not. */
interface DocumentChange {
    content: string;
    password: string | undefined;
    edited: boolean;
}

/**
 * Encryption as document state. Every operation computes the next content from the document in
 * memory, in the document queue, and applies it with one `transition`. Nothing here writes the file.
 */
export class TextFileEncryptionModel {
    constructor(private model: TextFileModel) {}

    private get kind(): DocumentKind {
        const { content, password } = this.model.state.get();
        return documentKind(content, password);
    }

    get encrypted(): boolean {
        return this.kind === "locked";
    }

    get decrypted(): boolean {
        return this.kind === "unlocked";
    }

    get withEncryption(): boolean {
        return this.kind !== "plain";
    }

    /** Encrypt a plain document (it becomes locked), or change an unlocked document's password. */
    encrypt = async (password: string): Promise<void> => {
        await this.change(async (now) => {
            switch (documentKind(now.content, now.password)) {
                case "locked":
                    ui.notify(t("editors.fileAlreadyEncrypted"), "warning");
                    return undefined;
                case "unlocked":
                    return { content: now.content, password, edited: true };
                default:
                    return {
                        content: await shell.encryption.encrypt(now.content, password),
                        password: undefined,
                        edited: true,
                    };
            }
        });
    };

    /** Lock: encrypt the text in memory with the current password. */
    encryptWithCurrentPassword = async (): Promise<void> => {
        await this.change(async (now) => {
            if (now.password === undefined) {
                ui.notify(t("editors.noPasswordSetForEncryption"), "warning");
                return undefined;
            }
            return {
                content: await shell.encryption.encrypt(now.content, now.password),
                password: undefined,
                edited: false,
            };
        });
    };

    /** Unlock: decrypt the text in memory. False for a wrong password or a document that is not locked. */
    decrypt = (password: string): Promise<boolean> => this.change(async (now) => {
        if (documentKind(now.content, now.password) !== "locked") return undefined;
        return {
            content: await shell.encryption.decrypt(now.content, password),
            password,
            edited: false,
        };
    });

    /** Remove encryption from an unlocked document. The next save writes plain text. */
    makeUnencrypted = async (): Promise<void> => {
        await this.change(async (now) => now.password === undefined
            ? undefined
            : { content: now.content, password: undefined, edited: true });
    };

    showEncryptionDialog = async (message?: string) => {
        const kind = this.kind;
        const mode = kind === "locked" ? "decrypt" : kind === "unlocked" ? "change" : "encrypt";
        const password = await ui.password({
            mode,
            message: message ?? (mode === "change" ? t("dialogs.passwordChangeNotice") : undefined),
        });
        if (!password) return;

        if (mode === "decrypt") {
            await this.decrypt(password);
        } else {
            await this.encrypt(password);
        }
        this.model.page?.mainEditor?.traits.get(TEXT_NAVIGATION_TRAIT)?.focus();
    };

    /** Run one operation in the document queue; compute again when the document changed meanwhile.
     *  Editors write late (debounce): their pending text is flushed before the snapshot and again
     *  before the "still current" test, so no edit is left behind for the locked document to reject. */
    private change(
        compute: (now: DocumentSnapshot) => Promise<DocumentChange | undefined>,
    ): Promise<boolean> {
        return this.model.io.queue.run(async () => {
            for (;;) {
                if (this.model.io.isDisposed) return false;
                this.model.flushPendingEdits();
                const now = takeSnapshot(this.model.state.get());
                try {
                    const next = await compute(now);
                    if (this.model.io.isDisposed) return false;
                    this.model.flushPendingEdits(); // typed during `compute`: see Step 5a
                    if (!isCurrent(now, this.model.state.get())) continue;
                    if (!next) return false;
                    this.transition(next);
                    return true;
                } catch (error) {
                    if (!isCurrent(now, this.model.state.get())) continue;
                    ui.notify(errMessage(error, "Unknown encryption error"), "warning");
                    return false;
                }
            }
        });
    }

    /** Pipe stage, content, password, flags and encoding change together, with no await between. */
    private transition({ content, password, edited }: DocumentChange): void {
        const pipe = this.model.pipe;
        // US-2460: `const before = takeSnapshot(this.model.state.get());` belongs here (see below).
        // Cloned first: a clone that throws leaves the document as it was.
        if (pipe) this.model.io.setPrimary(pipeForDocument(pipe, password));
        this.model.state.update((s) => {
            s.content = content;
            s.password = password;
            s.encrypted = documentKind(content, password) === "locked";
            s.encoding = "utf-8";
            if (edited) {
                s.modified = true;
                s.temp = false;
            }
        });
        // US-2460: `if (!edited) sync.rebase(before, { content, password });` belongs here.
        if (this.model.state.get().modified) this.model.io.markModificationUnsaved();
    }
}
```

`alertEncryptionError` has no other caller and goes away.

### Step 4: `TextFileIOModel.ts`

1. Members:

```ts
    /** One queue per document for save, reload and encryption changes. US-2460 moves it into SourceSync.
     *  No dialog is ever open inside it. */
    readonly queue = new SerialQueue();          // from "../../../shared/serial-queue"
    private disposed = false;
    get isDisposed(): boolean { return this.disposed; }
    // dispose(): set `this.disposed = true;` first
```

2. `saveFile`: the Save As dialog stays outside; everything after `if (!savePath) return false;` moves into
   `private writeDocument(savePath: string): Promise<boolean>` and the call is
   `return this.queue.run(() => this.writeDocument(savePath));`. `writeDocument` returns `false` when `this.disposed`, and
   reads `filePath`, `content` and `password` itself (not the values from before the dialog). Changes inside it:

```ts
// before: Save As pipe
const newPipe = new ContentPipe(new FileProvider(savePath), [], this.model.pipe?.encoding);
// after: an unlocked document stays encrypted
const newPipe = new ContentPipe(
    new FileProvider(savePath),
    password === undefined ? [] : [new DecryptTransformer(password)],
    password === undefined ? this.model.pipe?.encoding : "utf-8",
);
```

```ts
// remove from the final state update
if (savePath !== filePath) {
    s.password = undefined;
    s.encrypted = false;
}
```

The "same file" test stays `savePath === filePath && this.model.pipe?.writable`. Draft clearing and the other flags stay as
US-2458 leaves them (the check against text typed during the write is US-2460).

3. `onFileChanged` runs in the queue, so a reload cannot read through the old cipher stage and write its result after a
   Lock (that would put plain text into a locked document):

```ts
private onFileChanged = (): Promise<void> => this.queue.run(() => this.reloadFromSource());
// reloadFromSource = the present body, starting with `if (this.disposed) return;`
```

4. In `restore` and the reload, every `s.encrypted = shell.encryption.isEncrypted(x)` becomes
   `s.encrypted = documentKind(x, s.password) === "locked"`.

### Step 5: `TextFileModel.changeContent`

```ts
// before
state.encrypted = shell.encryption.isEncrypted(newContent);
// after
state.encrypted = documentKind(newContent, state.password) === "locked";
```

### Step 5a: `TextFileModel.flushPendingEdits()`: an editor's late write happens before an operation reads

US-2460 calls the same method before a save and before a reload. The host cannot find its editor through the page (the
Links view can be a secondary view; `BrowserBookmarks` hosts a `LinkEditor` with no page), so the owning editor
registers a hook when it adopts the host.

`TextFileModel.ts`:

```ts
    private pendingEditsHook: (() => void) | undefined;

    /** The owning editor's hook. Returns a release that clears it only while it is still this one. */
    setPendingEditsHook(hook: () => void): () => void {
        this.pendingEditsHook = hook;
        return () => { if (this.pendingEditsHook === hook) this.pendingEditsHook = undefined; };
    }

    /** Write what the owning editor still holds. Synchronous; no draft is awaited. */
    flushPendingEdits(): void {
        this.pendingEditsHook?.();
    }
```

`editors/base/content-host-slot.ts`: `ContentHostSlotOptions` gets `readonly flushPendingEdits?: () => void;`, and
`adopt` adds, after `teardownSubscriptions()` (which `extract` and `dispose` also run, so both release the hook):

```ts
        const flush = this.options.flushPendingEdits;
        if (flush) this.registerSubscription(host.setPendingEditsHook(() => flush()));
```

`editors/base/TextHostEditorModel.ts`: pass `flushPendingEdits: () => this.flushPendingEdits()` to the slot and add
`protected flushPendingEdits(): void {}`.

Overrides, all synchronous, none touching drafts:

- `LinkEditor.ts`, `EnvVarsEditor.ts`: `protected override flushPendingEdits(): void { this.onDataChanged(); }`.
  `onDataChanged` already returns for a locked or unparseable document (`error` / `status`).
- `GridEditor.ts`: serialize now if a serialize is queued, and let the queued microtask do nothing:

```ts
    protected override flushPendingEdits(): void {
        if (!this._serializeQueued || this._host?.encrypted) return;
        this.serializeQueuedEdits();
    }

    private serializeQueuedEdits(): void {
        this._serializeQueued = false;
        this.setRowCount(this.liveRows().length);
        this.onDataChanged();
    }

    // in scheduleSerialize(), the microtask body becomes:
    void Promise.resolve().then(() => {
        if (this._serializeQueued) this.serializeQueuedEdits();
    });
```

  A grid is queued only by an edit of parsed rows, so an unparseable document has nothing to flush.
- `LogViewEditor.ts` (its 300 ms rewrite of dirty entries): move the body of `flushDirtyDebounced` into
  `private flushDirty()`, keep `flushDirtyDebounced = debounce(() => this.flushDirty(), 300)`, and override
  `flushPendingEdits` as `if (!this._host?.encrypted) this.flushDirty();`.

`change()` calls `flushPendingEdits()` inside the queued task before `takeSnapshot`, and again after `compute`: an edit
made during key derivation may still be waiting for its debounce, `isCurrent` would not see it, and Step 5b would then
reject it. `saveState()` is not used: it writes a draft, and a draft that cannot be written must not stop the operation.

### Step 5b: no editor writes into a locked document

`editors/base/content-host-slot.ts`:

```ts
// before
        if (!this._host) return;
        this.echoGuard.arm(content);
// after
        // A late debounced write, a log append or a board write would replace cipher text with plain
        // text that has no password.
        if (!this._host || this._host.encrypted) return;
        this.echoGuard.arm(content);
```

This covers Link, Env Vars, Grid, Log View and content-host boards (`BoardContentEditorModel.applyBoardContent` →
`contentHostSlot.write`). Direct `changeContent` callers are not affected, so a script that sets `page.content` still
works. A log entry appended while the document is locked is not stored in it.

**What a board sees.** At Lock it receives `host.onContentChange` with the cipher text, as today. A later
`host.setContent` is ignored: the document does not change and no event is sent. The board's own shim
(`src/board-shim/host-content-api.ts`) cached the value, so its `getContent()` returns what the board wrote until the
next content change (Unlock sends the document's text and replaces it). The host does not echo the cipher text back,
because a board that writes from `onContentChange` would loop. `assets/guides/agents/boards/lifecycle-and-ui.md`, after
"a `getContent()` right after returns the written value", add: "A write to a locked encrypted file is ignored."

### Step 6: `TextFileModel.getDescriptor` keeps view settings of encrypted documents out of the session file

View settings repeat document text (column names, filter values, search text, selected tag), so none are persisted for a
document that is not plain. There is no list of editors: a new editor cannot leak.

```ts
// before
if (s.editorSettings !== undefined) metadata.editorSettings = s.editorSettings;
// after
if (s.editorSettings !== undefined && documentKind(s.content, s.password) === "plain") {
    metadata.editorSettings = s.editorSettings;
}
```

The settings stay in memory for the session. An encrypted document loses all of them on restart or a move to another
window.

### Step 7: full reset of the Monaco model when the document kind changes

`editors/shared/MonacoEditorHostView.ts`, next to `setValue`:

```ts
    /** Replace the whole text: no undo back to the old one, and line endings are read from the new text. */
    public resetValue(value: string): void {
        const editor = this.assertReady();
        const model = editor.getModel();
        if (!model || model.getValue() === value) return;
        const previousSuppression = this.suppressOnChange;
        this.suppressOnChange = true;
        try {
            editor.setValue(value);
        } finally {
            this.suppressOnChange = previousSuppression;
        }
    }
```

`editors/monaco/MonacoBodyView.ts`:

- `HostSlice` gets `unlocked: boolean`; `selectHostSlice` adds `unlocked: state.password !== undefined`.
- New helper `const sliceKind = (s: HostSlice) => s.unlocked ? "unlocked" : s.encrypted ? "locked" : "plain";`
- New field `private shownKind = "";`, set to `sliceKind(slice)` in `mountHostIfPresent`.
- `syncHost`:

```ts
// before
view.setValue(slice.content);
// after
const kind = sliceKind(slice);
if (kind === this.shownKind) view.setValue(slice.content);
else view.resetValue(slice.content);
this.shownKind = kind;
```

The compare editor and the file diff already use `setValue` on the models, which clears undo.

### Step 8: password dialog mode "change"

- `api/dialogs/PasswordDialog.ts`: `mode: "encrypt" | "decrypt" | "change"`.
- `api/types/ui.d.ts` `IPasswordOptions.mode`: same union; comment: `"encrypt" and "change" show the confirm field`.
- `ui/dialogs/PasswordDialogView.ts`: the confirm field already depends on `!isDecrypt`. Title: `decrypt` →
  `passwordTitleDecrypt`, `change` → `passwordTitleChange`, else `passwordTitleEncrypt`. Button: `passwordDecrypt`,
  `passwordChange`, `passwordEncrypt`.
- `src/shared/i18n/en/dialogs.ts` (translations at epic completion):

```ts
    passwordTitleChange: { message: "Change Password" },
    passwordChange: { message: "Change Password", note: "Button that submits the Change Password dialog." },
    passwordChangeNotice: { message: "The new password applies when you save the file." },
```

### Step 9: texts

- `scripting/api-wrapper/TextEditorFacade.ts` rows:
  - `showEncryptionDialog`: summary "Ask the user for a password to encrypt, unlock or change it; you never see it. Writes
    nothing until saveFile."
  - `encryptWithCurrentPassword`: summary "Lock an unlocked document with the password in memory; writes nothing.",
    caution "locks the document".
  - `makeUnencrypted`: summary "Remove encryption from an unlocked document; the file changes only on save.", caution "the
    next save writes plain text".
- `api/types/text-editor.d.ts`: the same three comments; `decrypted`: "Whether an encrypted document is unlocked. Save As
  keeps it encrypted."
- `assets/guides/encryption.md`:
  - Encrypting: replace the last paragraph with "The content in the editor is now encrypted and the tab is modified. The
    file does not change until you save."
  - Changing the Password: add "The document stays unlocked. The file keeps the old password until you save."
  - New section **Locking again**: "Click the open lock (🔓) on the tab. Unsaved edits stay in the locked text. Save writes
    it."
  - Removing Encryption: "The document becomes plain text. The file stays encrypted until you save."
  - New section **Saving and copies**: "Save and Save As of an unlocked document write encrypted text (UTF-8). Use Make
    Unencrypted for a plain copy. After a restart an unsaved encrypted document opens locked; unlock it to see your edits.
    View settings of an encrypted file (columns, filters, word wrap and the like) are not kept over a restart."
  - New section **A file that rejects its new password**: the four rescue steps from above.
- `assets/guides/whats-new.md`, 5.0.26 Bug Fixes: "**Encrypted files keep your edits.** Locking and unlocking no longer
  drop unsaved text, Change Password no longer encrypts the file twice (see the File Encryption guide to rescue such a
  file), Save As of an unlocked file stays encrypted, and only Save writes the file."
- `doc/architecture/content-pipeline.md`, "Clone-and-Try Pattern": remove the `decript()` example and the sentence about
  locking; write that the text host never reads the source to change encryption: `pipeForDocument` builds the pipe for the
  new state and `TextFileEncryptionModel.transition` installs it together with the content. Add `document-state.ts` to the
  file table.

### Step 10: verify

`npm run typecheck`, `npm run lint`, `npm run test:ui -- --area core/documents,core/files`.

## Handed to US-2460

Call `model.flushPendingEdits()` (Step 5a) before a save and before a reload reads the document.

1. **Rebase after lock and unlock.** A transition with `edited: false` changes the document's content but not what the
   file means. If the snapshot before it equalled the baseline, the snapshot after it becomes the baseline:
   `rebase(before, after)`, at the two marked places in `transition`. `rebase` does nothing when `before` is not the
   baseline. It replaces the draft's `noteUnlocked()` and also covers Lock.
2. **The file's own encoding.** After Encrypt (not yet saved) the pipe says `utf-8` while the file is still, for example,
   windows-1251 plain text; a read through that pipe would decode garbage. US-2460 keeps the source encoding with the
   stamp and reads the source with it.

   Until then `reloadFromSource` cannot hit this: it re-reads only when the document is not modified, Encrypt, Change
   Password and Make Unencrypted all set `modified`, and they share its queue, so none can run between its `modified`
   check and its read. Lock and Unlock leave `modified` unset, but Unlock and Lock happen on a file that is cipher text
   (UTF-8, or UTF-16 with a BOM, which `decodeBuffer` detects before the pipe's encoding).

## Concerns (resolved)

- **A save running while the provider is replaced.** Save, reload and encryption share one queue, so none overlaps.
  `applyRenamedPath` is not queued; it replaces the pipe synchronously with one that keeps the stages, and the transition
  reads `model.pipe` only when it applies. `FileProvider.dispose` aborts write sessions only, never a `writeBinary`.
- **Typing during key derivation.** The operation computes again until the snapshot is unchanged. Each pass takes about
  0.1 s, so it ends at the first pause.
- **Page closed during derivation.** `isDisposed` stops the operation before it changes state or schedules a draft.
- **Lock of an unmodified document** produces cipher text that differs from the file (new IV). It is not modified, and
  nothing is written. US-2460 must not treat "content differs from baseline" alone as an edit (the epic already requires
  `modified` as well), and its "same text as the baseline" conflict check compares file text with a locked or unlocked
  document: compare after decrypting, or keep the source text in the baseline.
- **Untitled documents** have no pipe; the transition only changes state. Save As builds the cipher stage from the
  password.
- **Encoding.** A legacy or UTF-16 file becomes UTF-8 when it is encrypted and stays UTF-8 after Make Unencrypted.
- **Unlocked text beginning with `ENC-v001:`** counts as unlocked, not locked, so the editor stays writable. This is what
  makes the rescue work without a save.
- **Monaco test helpers.** The tests click the tab icon and type into the dialog; the dialog's `data-name` values do not
  change.

## Tests

File: `integration-test/tests/core/documents/encryption.test.mjs`. Run on the unfixed code (commit `7a4eb3d2`):

15 of the 17 tests fail, 2 pass. The first 15 ran together; the two added after review ran one at a time.

| Test | Unfixed code | Why |
|---|---|---|
| lock after an unsaved edit keeps the edit | FAIL: original text after unlock | Lock shows the disk text (CORE-B3) |
| unlock after a restart shows the unsaved edit | FAIL: original text | unlock reads the disk (CORE-B3). One earlier run timed out waiting for the locked page instead; a restart right after the edit can also lose the draft (CORE-B8, US-2458) |
| Change Password then save | FAIL: the old password still unlocks | double encryption (CORE-B4) |
| Encrypt does not touch the file | FAIL: file holds cipher text | `encrypt` writes |
| Change Password does not touch the file | FAIL: file rewritten | `encrypt` writes through the old stage |
| Make Unencrypted does not touch the file | FAIL: file holds plain text | `makeUnencrypted` writes |
| windows-1251 round trip | FAIL: text correct but every LF became CRLF | the model keeps the line ending of the one-line cipher text |
| UTF-16LE round trip | FAIL: encrypt, save and reopen pass; the first Unlock never happens (`decrypted` stays false) | the save wrote UTF-16 cipher text, which the UTF-8 `decrypt` stage cannot read |
| cipher file stored as UTF-16 unlocks | FAIL: never unlocks | same |
| encrypted ZIP entry | FAIL: original text after lock and unlock | CORE-B3 |
| untitled page | FAIL: LF became CRLF | line ending of the cipher text |
| Save As of an unlocked document | FAIL: the copy is plain text | `saveFile` drops the password |
| Undo right after unlock | FAIL: cipher text comes back | undoable `executeEdits` |
| Grid settings are in no profile file (needs launch) | FAIL: `data/openFiles0.json` holds a marker | `editorSettings` is persisted |
| Lock right after a Links edit | FAIL: the added link is not in the locked text | Lock shows the disk text (CORE-B3). After the rewrite it guards Step 5a: edit and Lock run in one task, inside the 300 ms delay |
| wrong password changes nothing | pass | guard for the rewrite |
| rescue of a twice-encrypted file | pass (the old code gets there by writing the file in between) | guard for the rewrite |

The Save As test answers the native dialog: it wraps `window.electron.ipcRenderer.sendMessage` in the test instance for
one `showSaveFileDialog` request and emits the `endpoint-reply` itself.

## Acceptance criteria

- [x] All tests in `core/documents/encryption.test.mjs` and the two encryption tests in `core/files` pass.
- [x] No encryption operation writes the file; only Save and Save As do.
- [x] Unsaved edits survive Lock → Unlock and restart → Unlock.
- [x] Change Password then Save produces one layer that only the new password opens.
- [x] Save As of an unlocked document writes cipher text.
- [x] Ctrl+Z right after Unlock leaves the plain text; an LF file keeps LF after Unlock and an edit.
- [x] No profile file holds view settings of an encrypted document.
- [x] An edit made just before Lock, Encrypt, Change Password or Make Unencrypted is in the result.
- [x] No editor or board write changes a locked document; a script's `page.content` still does.
- [x] `npm run typecheck` and `npm run lint` pass.

## Implementation notes

Deviations from the plan:

- `decodeBuffer` (`core/utils/text-encoding.ts`) reads ASCII cipher text as UTF-8, ahead of a remembered encoding and of
  jschardet. jschardet reads about 1% of random `ENC-v001:` files as UTF-7. Unlock used to read the disk through the
  `decrypt` stage and was immune; unlocking from memory would have failed for those files. It showed as one failure of a
  drafts test. New test: "a cipher file that charset detection reads as UTF-7 unlocks".
- `takeSnapshot` / `isCurrent` accept the host state's optional `password` (the planned signature did not type-check).
- The `// US-2460:` marker comments of Step 3 are left out; "Handed to US-2460" says where the calls go.

Final results: `typecheck`, `lint`, `guides:check` (145 pages) pass. `core/documents` encryption and drafts tests:
32 passed. Areas `core/files`, `core/session`, `editors/env-vars`, `editors/links`, `editors/text`, `editors/grid`,
`editors/log-view`, `shell/dialogs`: 95 passed. Not covered by a test: the locked-document guard against board and log
writes, and the Change Password dialog texts. `doc/architecture/content-pipeline.md` waits for epic completion.

## Files changed

| File | Change |
|---|---|
| `src/renderer/editors/content-host/document-state.ts` | new: snapshot, document kind, pipe for a document |
| `src/renderer/editors/content-host/TextFileEncryptionModel.ts` | rewritten |
| `src/renderer/editors/content-host/TextFileIOModel.ts` | queue, disposed flag, save keeps encryption, reload queued |
| `src/renderer/editors/content-host/TextFileModel.ts` | `changeContent`, `getDescriptor`, `flushPendingEdits` |
| `src/renderer/editors/base/content-host-slot.ts`, `TextHostEditorModel.ts` | flush registration, locked-document guard |
| `src/renderer/editors/link-editor/LinkEditor.ts`, `env-vars/EnvVarsEditor.ts`, `log-view/LogViewEditor.ts`, `grid/GridEditor.ts` | `flushPendingEdits` override |
| `assets/guides/agents/boards/lifecycle-and-ui.md` | a write to a locked file is ignored |
| `src/renderer/content/ContentPipe.ts`, `src/renderer/api/types/io.pipe.d.ts` | `clone({ encoding })` |
| `src/renderer/editors/shared/MonacoEditorHostView.ts`, `src/renderer/editors/monaco/MonacoBodyView.ts` | reset on kind change |
| `src/renderer/api/dialogs/PasswordDialog.ts`, `src/renderer/ui/dialogs/PasswordDialogView.ts`, `src/renderer/api/types/ui.d.ts` | "change" mode |
| `src/shared/i18n/en/dialogs.ts` | three messages |
| `src/renderer/scripting/api-wrapper/TextEditorFacade.ts`, `src/renderer/api/types/text-editor.d.ts` | texts |
| `assets/editor-types/{io.pipe,ui,text-editor}.d.ts` | generated copies |
| `assets/guides/encryption.md`, `assets/guides/whats-new.md`, `doc/architecture/content-pipeline.md` | docs |
| `integration-test/tests/core/documents/encryption.test.mjs` | new tests (written) |
| `src/renderer/core/utils/text-encoding.ts` | ASCII cipher text is always read as UTF-8 (see Implementation notes) |

## Files that need no change

`DecryptTransformer.ts`, `api/shell/encryption.ts`, `BoardEnvStore.ts`, `BrowserBookmarks.ts`, `EnvVarsEditorFacade.ts`,
`PageTabView.ts`, `PageTabsView.ts`, `editor-menu-items.ts`, `BoardEditorModel.ts`,
`BoardContentEditorModel.ts`, `board-shim/host-content-api.ts`, `BoardContentResources.ts`, `HtmlEditor.ts`,
`CompareEditor.ts`.
