---
title: "What's New"
audience: both
summary: "Release notes, newest first — the last 10 releases in full, older ones condensed to features and breaking changes; call guides.whatsNew instead for just the running version's section."
---

# What's New

Release notes and changelog for Persephone (formerly js-notepad).

---

## Version 5.0.28 (Upcoming)

### Improvements

- **A new look.** Rounded panels on a darker ground, and the same controls everywhere. Your themes, layouts and files stay as they are.
- **Grid filters with conditions.** The filter of a column offers **is none of**, **contains**, **starts with**, **is empty** and more, a range for numbers with a small calculator, and a calendar for columns of dates with periods such as **Last month**. You no longer choose the kind of filter in **Edit Columns**. Saved filters are kept.
- **Grid: a list of columns.** The new **Columns** button hides, shows and orders columns at once, and **Reset** brings back what the file says. **Edit Columns** beside it is for names, types, adding and deleting.
- **Dialogs have their main button first and Cancel last,** and the main button is coloured, red when it deletes or overwrites. A click beside a dialog closes none any more.
- **Search in Markdown finds a phrase as you typed it,** also in code and in closed sections, and keeps its text when you close it.
- **Pictures, SVG and Mermaid have zoom buttons.** A double-click changes between all of it and the actual size. A small SVG is enlarged, and the zoom stays while you edit the text of an SVG or a diagram.
- **Explorer search starts with the first letter and finds folders too.** The arrow keys go through the results while you type, and `Enter` opens one. A double-click or `Enter` also opens and closes a folder.
- **More works with the keyboard.** Arrow keys move in link lists and folder pages, and `Shift` with them selects in a folder page. A splitter moves with the arrow keys, and a double-click gives it its first size again.
- **The active tab of a browser page and of the Terminal has a border in the accent color,** so you find it in a narrow tab panel too, when all tabs have the same icon.
- **Browser tabs: the middle mouse button closes a tab,** and with the focus in the tabs so does `Delete`; `Ctrl+Up` and `Ctrl+Down` move it.
- **Small helps in fields and lists.** A field with text shows an **×** to empty it while the mouse is on it, a long drop-down list can be made larger at its corner, and a path without enough room puts its first parts into a menu.
- **Terminal and REST Client have the new look too.** The tabs of the Terminal look and work like those of the browser, and **Find** marks every place and counts them. REST Client has more room for the body and the response, a search for requests, find and replace with `Ctrl+F`, and remembers the sizes of its panels and the closed collections.
- **Close several terminals at once.** Right-click a tab of the Terminal board for **Close**, **Close Other Tabs** and **Close Tabs Below**.
- **Boards without a status bar have no empty footer** below them any more, for example the Excel Viewer.
- **Boards can lie on the page with panels of their own,** like Settings or the browser, without a frame around all of them (`ownPanels` in the manifest). The new Agent Chat and Excel Viewer do.
- **New boards look like Persephone.** A board that you or your AI agent creates starts with persephone-ui-kit, the controls that Persephone itself is made of. Each board has its own copy, which an update of Persephone never changes. Agents have a guide for designing a good board, the documentation of all components without the internet, and calls to add or update the kit (`boards.copyUiKit`, `boards.getUiKit`). Your existing boards stay as they are.
- **Explorer tooltips show file details.** Point at a file in the Explorer to see its size and modified time under its path.
- **Folders have an icon of their own,** the same size as the icons of files, instead of an emoji. In the header of the Explorer a plain arrow goes up to the parent folder, and **Collapse All** shows a small closed tree, as in Markdown Preview.

### Bug Fixes

- **Browser: typing in the address bar always lists your matching earlier searches,** also in a new tab of the page and after `Escape` closed the list.
- **The list of editors and boards at the arrow beside + opens at once.** With many boards its first opening took a second or more. The names and icons of the boards now fill in while it is open.
- **The language icon of a tab that is not active no longer lights up** under the mouse. A click on it shows the page, as on the rest of the tab.
- **No "Board" tooltip any more** while the mouse is over a board.
- **`Ctrl+A` is for the page you see.** After pages had changed while Persephone was in the background, it could still work in the page that was shown before, and what you typed next went to the wrong place in your text.
- **The open Menu Bar keeps the keyboard.** A page shown just before it no longer takes it, and a page you choose in the bar gets it when the bar closes.
- **MCP Log: entries are kept when the page is opened again** right after it was closed.
- **Browser: a new profile with the name of a deleted one starts clean.** It could get the old site permissions, or not load its first page.
- **Browser: a link opened in a new Tor page** no longer puts the caret in the address bar while Tor connects.
- **CSV without a header row: columns stay where you put them.** After you moved a column, each later visit with an edit could write the columns in another order.
- **Edits after switching the editor survive a crash.** When you had switched a page, from text to Grid for example, and Persephone then ended without closing, your last edits could be lost.
- **Explorer: keys are for the outlined row.** After the arrow keys had gone on to another row, `Delete`, `F2`, `Ctrl+C` and `Ctrl+X` still took the row you had clicked.
- **Explorer: a click opens the file again** after you had cancelled the question about unsaved changes, and also a file that a script had only revealed.
- **A damaged entry in the saved session costs only that page.** Before, the window did not open any more. The file is kept as a copy.
- **Agents can point at the drawing tools of Image Viewer.** The names in its `elements` list did not exist.
- **Links within a page work in HTML Preview.** Clicking a `#` link, such as a table of contents or the page tabs of a prototype, now goes there. Links to other pages are still blocked; use **Open in browser** for them.
- **Boards: the last messages of a closed channel are not lost.** A board that starts to read a service or terminal channel after the other side closed it still gets what was sent, such as the screen and exit code of an ended terminal.

### Breaking Changes

- **Scripts: `page.editor.filters` of a grid has a new form.** Each `value` is a condition such as `{ op: "in", values: [{ value, label }] }` or `{ op: "range", from, to }`; `type: "text"` is gone.
- **Scripts: `ui.dialog.confirm` in the Log View shows `["Yes", "No"]` by default,** in this order. Buttons that you give stay as you give them.
- **Scripts and agents that look for elements of Persephone's window:** the browser tabs are `browser-tabs-root` (it was `tabs-panel-host`), **Edit Columns** is `grid-edit-columns`, and `grid-search-clear` is gone. Rows, menus, dialogs and grid cells have other `data-type` values and classes; use a `data-name`, a role or `elements`.
- **Themes: 28 colours that nothing used are gone,** such as those of the grid and the minimap. A custom theme that sets one still works. `app.themes.contrast()` compares status texts with the page background (`error-text/bg-default`).
- **Scripts and agents that click in the REST Client:** `method-label`, `body-language` and `response-language` are no `<select>` any more. Click the field, then an option such as `method-post` or `body-language-json`.
- **Scripts: `minor` of a menu item has no effect,** and `closeSearch()` of Markdown Preview keeps the search text.

---

## Version 5.0.27

### Improvements

- **Agents are not held by a notification, and get plain errors.** An agent's `ui.notify` returns at once instead of waiting until the message closes. Errors are told in plainer words; scripts get the same messages for a wrong kind of value, and setting a page's text to `null` is now an error.
- **Opening a page returns the page.** Scripts and agents get the opened page back from `app.pages`, and the page list that an agent reads shows the address of a browser page, but not of your private ones.
- **Browser automation: input works on a page in the background.** A click, typing, wheel or screenshot on a page or tab that is not visible is answered at once and leaves your active page and focus alone; keys no longer go to the page in which you type. A screenshot of a hidden board is refused instead of showing another page, and a click that the page never received is now an error.
- **Browser automation: a navigation wait follows its own navigation.** `navigateAndWait`, `back`, `forward` and `reload` no longer answer with a load that was still pending; a stopped load, a 204 answer and a download are reported at once; `networkidle` ends on pages with cross-site frames, and a hash change during a load no longer ends the wait early.
- **Browser automation: a page dialog ends the waiting call.** Under the dialog policy `manual`, a call that opens an `alert` or `confirm` returns at once with the dialog, the call that answers it and a `runId`, instead of waiting 25 seconds. `handleDialog(true, null, { tabId })` no longer fails.
- **Browser automation: a snapshot shows the content of every frame.** Frames of the same site, `srcdoc` and nested frames are printed below their frame line, a frame that cannot be read says why, and passwords in frames are masked. `snapshot` takes every locator form as `root`, and frame refs keep their number over new snapshots.
- **Agents get help for what they cannot use, and fewer events.** They can read the help of a refused window, page or board, use the app window while a private page that they opened is visible, and hear about a changed board or web page only if they have used it. They cannot take a picture of a board while something private of yours covers it.
- **Browser page help is grouped by the work.** An agent reads the members of a browser page as go to a page, read, act and wait, then the special tools, and finds the options of a member in that member's help. `wait`, `waitForSelector` and `exists` are no longer listed; they still work.
- **Agents can read about a browser page before they open one.** `editors["browser-view"].$help` lists its members and `<member>.$help` explains each, without opening a page.
- **Agents read less help twice, and find members by name.** `$help` prints a member list in full once per session, then only the names; `hints: "always"` repeats it. `helpSearch("open a file")` gives `pages.openFile` first, and a member is listed once, also when several pages have it.
- **Shorter guide answers for agents.** Reading `guides` or a guide folder gives the names in it, and `guides.tree()` lists every page with its title. A board that used `persephone.call("guides")` for that list now calls `persephone.call("guides.tree", { args: [] })`.
- **Every capability path shown to an agent works.** A chosen provider no longer lists the providers again, and a name with a hyphen is written in brackets.
- **Agents are told about a misspelled option.** A `call` with an option name that the method does not know still returns its result, now with a warning that names it.
- **Browser automation: labels, URL patterns and `await`.** `select` takes an option's label; `waitForResponse`, `waitForURL` and `route` take an exact URL, a glob or a `/path`, and a timeout says how the pattern was read; `evaluate` accepts top-level `await` in a code string.
- **Browser automation: reach content in frames.** A `frame=` selector step (`frame=#pay >> role=button`) works in actions, reads and waits, also for nested and repeated iframes. `boundingBox` and element screenshots now work in cross-site frames, and a click on a frame element that the outer page covers is reported.
- **Browser automation: selectors reach into open shadow roots.** A selector that matched one element can now match several, because open shadow roots are searched too. `css=` names the CSS engine, `waitFor` takes every locator form, and a ref written as a plain string such as `"e12"` is explained.

### Bug Fixes

- **Links between local pages work in the Browser.** An HTML page opened from disk can open other local files in the same tab, a new tab or a frame, as in Chrome and Edge. Web pages still cannot, and network shares open only from pages on the same host.
- **Synthetic typing in a cross-site frame.** `type` with `synthetic: true` no longer crashes the page when it types key by key, or into an editable area, inside a cross-site frame.

---

## Version 5.0.26

### New Features

- **Private pages ask less and allow less.** Tor pages get no notifications and no protected (DRM) content, and an Incognito page asks before it plays protected content.
- **Deleted files go to the Recycle Bin.** Deleting local files and folders in Explorer, folder pages, library folders and the Mneme tree now moves them to the Recycle Bin (Trash on Linux). If an item can't go there, a separate question comes before it is deleted permanently. Boards' `trashFile` now fails in that case instead of deleting.
- **Annotate images in Image Viewer.** Hold Ctrl (Cmd on macOS) to draw with a pencil, lines, arrows, rectangles, or a highlighter; choose colors and widths, pin the tools, undo or clear, then copy or save the marked image. Marks survive restart, and drawing past an edge adds white space.
- **Terminal is built in.** The Terminal board now ships with Persephone: local shells in a Persephone tab with nothing to install (SSH sessions still need the SSH board). **Open Terminal here** on a folder opens it in that folder; switch back to your external terminal in **Settings → Terminal**. A Terminal board installed earlier from the catalog stays on disk but is no longer used, and Board Info offers to remove it.
- **Record microphone and computer audio in full stereo quality.** Install the new Audio Recorder board from the catalog to record either source or both, then review, crop, and save the result as MP3. Board authors can use the unfiltered 48 kHz stereo capture in `audio@1` with bridge `1.78.0`.
- **Web-app tests can assert a failure in one line.** `ctx.expect.rejects(fn, { message, code })` passes when the call fails and gives you the error.

### Improvements

- **Stronger file encryption.** Each save uses its own random salt and more key rounds (`ENC-v002`). Old files open as before and change when you unlock and save them. **5.0.25 and earlier cannot open a file saved this way:** update every computer that shares it.
- **A script's `console` output appears in the Log View.** `console.log`, `info`, `warn` and `error` are shown there once the script used `ui` (not for scripts on private pages). `ui.preventConsoleLog()`, `preventConsoleWarn()` and `preventConsoleError()`, which had no effect before, turn it off.
- **REST Client reads more commands.** Paste cURL for bash, cmd or PowerShell, or a fetch call, into the URL field; a notice names the parts that were not applied.
- **Git work with the built-in Git is faster on Windows.** Publishing or releasing to a catalog takes about a fifth less time.
- **`persephone-test --attach` refuses an app older than 5.0.25** and says so before it changes anything.
- **A new blank board starts from better files.** It uses the app's toolbar and button styles and has an example backend script that needs no Node install.
- **Dialogs show a small icon beside the title,** such as a padlock on the password dialog.

### Bug Fixes

- **Catalog installs and updates are safer.** You can cancel a download, a failed change puts the old files back, and items behind a linked folder or mapped drive work.
- **Push and Release show what they send.** Changed files are listed before anything is pushed, and executable files stay executable.
- **Removing keeps your work.** Uninstalling a board you published from this computer keeps its folder, and removing a toolset stops its running tools in all windows.
- **A board page agrees with itself.** After Save As or a rename a board works on the new file only, and what you type in a board's toolbar or in another of its views is no longer lost. Links open in a tab that shows the board, and a disabled or missing board says why.
- **Boards reach other computers only when allowed.** A board is refused a network path, proxy or content source outside its permissions before anything is contacted, and an installed board asks you before it takes content from a Tor or proxied page.
- **Tor and proxy stay with what you take out of a page.** Source, DOM, resources and links of a Tor or proxied page no longer load over your direct connection.
- **A private page ends completely.** Closing an Incognito or Tor page or its window, or moving it to another window, ends its session. It asks before a running download is lost, unsaved downloads are deleted, and its Save dialog adds nothing to Windows' recent files.
- **Agents no longer read your private dialogs.** Dialogs, menus and notifications of your Incognito and Tor pages show an agent no content.
- **Browser fixes.** A download link no longer removes the site's actions or denies an open permission request, a crashed page says so and offers Reload, the find bar no longer shows another tab's matches, and pressing Escape no longer lets a page open tabs or pop-ups.
- **No route, no requests.** A page of a browser profile that does not exist, or opened while the settings file cannot be read, loads nothing; deleting a profile stops its open pages; and a Tor page sends nothing until Tor is connected.
- **Mneme keeps documents safe.** Parallel edits, other encodings and interrupted writes no longer damage documents, a tool can't delete a whole root, and one bad root no longer stops the others: its row shows why.
- **Mneme indexes in the background.** A long Reindex no longer stops after a minute, writes are reported as done while indexing runs, a downloaded model works without a restart, one unreadable folder or file no longer breaks its root, failures of indexing or the model show their reason, a save asks before it overwrites an agent's change, and a removed document is marked deleted.
- **Board trust follows the board.** A rename no longer accepts a pending permission change or forgets remembered files, and a different board put into a trusted folder is asked about. A change of a board's `name` or `author` asks again too.
- **Saving no longer loses text.** Text typed while a file is saved or reloaded stays, saving over a file that changed on disk asks **Overwrite / Reload / Compare**, characters the file's encoding cannot hold ask to save as UTF-8, and a file that could not be read is not overwritten by an empty page. Scripts and agents get an error from `save()` instead of a dialog.
- **Unsaved changes survive restarts intact.** Edits of files that are not UTF-8 and of files inside archives now come back after a restart, a move to another window and Duplicate, and you are told when they cannot be written.
- **Encrypted files keep your edits.** Locking and unlocking no longer drop unsaved text, Change Password no longer encrypts the file twice (see the File Encryption guide to rescue such a file), Save As of an unlocked file stays encrypted, and only Save writes the file.
- **REST Client keeps what you type into a new or empty collection,** and a collection with missing fields or repeated ids can be edited, saved and sent.
- **The last edit is no longer lost in Excalidraw, REST Client and boards.** A change made just before `Ctrl+S`, closing the tab, reloading or switching the editor is now saved. Board authors: other content-host boards get this with `persephone.host.onFlush()` (bridge `1.81.0`).
- **The Excalidraw library is shared, not overwritten.** Items added in one drawing or window are no longer removed by another, and a library file that cannot be read is never replaced. Installing a library from the web works. Board authors: `writeFile()` can refuse to overwrite a file that changed, with its `expected` option (bridge `1.82.0`).
- **REST Client's "Copy as" is safe and complete.** A copied command carries every body type and runs nothing else; a request that the format cannot carry is refused with the reason.
- **REST Client keeps your place.** Typing, the caret, selection, scroll position and open menus stay when a response arrives, and invalid JSON in the headers blocks only that request.
- **REST Client tells text from binary by content,** and every response can be saved to a file.
- **A cURL link that needs a local file sends nothing** and says so.
- **Excalidraw never overwrites a drawing it can't read.** It shows the reason and **Open as text**; opening no longer marks a drawing as modified, the background and grid are saved, and the toolbar is translated.
- **Excalidraw follows the app theme** until you pick the other one with its button.
- **Link collections.** A saved link to a folder opens the folder, can be edited and is listed under its tags and host, and dragging it to another collection adds one link instead of the folder's files. Categories are stored in one form (no stray slashes or empty parts), imported links keep their order, links of a collection that was never saved can be dragged, and keys of the file that Persephone does not know are kept.
- **Delete takes only the rows you see.** Delete, copy, cut and drag in a tree leave out selected rows that the search or a closed folder hides, and a question about several items names them.
- **Linked folders open as folders.** Junctions and symbolic links to folders are marked with an arrow, and deleting one removes the link only.
- **File search skips exactly the folders you name** (`out` no longer skips `layout`), and results of a file can always be collapsed. Enter runs one search.
- **Git Diff follows the repository.** Staged and HEAD are read again after a stage, commit or checkout, and a renamed file compares with its old name.
- **Git uses your SSH and password programs** (`GIT_SSH_COMMAND`, `GIT_ASKPASS` and the like), and signature or encoding settings no longer break the history.
- **Files dropped onto a Mneme folder are imported,** and Persephone asks before it replaces a document.
- **Folder view modes chosen in two windows are both kept,** and a failed save shows a message.
- **The `..` row can't be deleted.** It can no longer be selected, renamed, deleted or dragged, and `Ctrl+A` leaves it out.
- **New File, New Folder and Rename no longer overwrite.** A name that already exists or isn't valid is refused, and the dialog stays open with the reason.
- **The Grid keeps every CSV column.** A CSV opened directly in the Grid shows and saves all its columns. In Edit Columns, swapping or shifting keys keeps the values, and adding a column works.
- **A failed download save loses nothing.** The old file and the finished download are both kept, and **Save again…** lets you retry while Persephone is running.
- **Dialogs work from the keyboard.** A dialog takes focus when it opens, confirmations start on **Cancel** or **No** (unsaved changes on **Save**), Enter on **Cancel** cancels, app shortcuts wait until the dialog closes, and dialogs that had empty titles now show them. Scripts can choose the focused button with `defaultButton` in `app.ui.confirm`, and retry or drop a failed download with `app.downloads.saveAgain` and `discardDownload`.
- **A tab drops onto another window where the windows overlap,** and board and browser-session windows with many tabs show both scroll buttons.
- **Menus and dialogs give the keyboard back.** Closing a dialog, menu, popup, dropdown or the Menu Bar returns the caret to where you were typing, a second click on the button closes what it opened, one `Escape` closes one thing, innermost first, and the new page list keeps the highlighted row while its items load.
- **Dropdown, tag and category lists open when you ask:** by click, typing or the arrow keys (dropdowns also by `Enter` or `Space`), no longer by `Tab`.
- **More works from the keyboard.** `Space` toggles checkboxes, buttons show where the keyboard is, and `Arrow Right` / `Arrow Left` open and close submenus.
- **Long dialogs scroll** and keep their title and buttons, and **Cancel** works while a rename or new file is running.
- **A new error is always shown;** older ones wait and are counted under the stack.
- **Fitted images fit again** when the window or panel changes size, and a sideways touchpad swipe scrolls the tabs.
- **Dropdowns and popups close when expected.** Tab closes a dropdown list, and a second click on the tab's sessions button, the pipe status or the File Diff revision picker closes its popup.
- **A typed tag or category is saved with the link,** also when you press **Save** or `Ctrl+Enter` right after typing it.
- **Explorer shows what is on disk.** A folder that was collapsed while many files changed at once no longer lists deleted items when you open it again.
- **Small interface fixes.** Tooltips work after you drag a file out of Explorer, and list rows keep their icons.
- **Ctrl+wheel zooms SVG and Mermaid previews without zooming the app.**
- **The window close button's × is easy to see on hover.** It is now white on red in every theme, like Windows' own title bar; it used to be gray and faded into the red.
- **Moving a tab to another window keeps its latest changes.** Unsaved text typed just before the move could be missing in the new window.
- **Boards can capture computer audio on Linux under Wayland.** The capture used to fail to start. It still needs at least one Persephone window that is shown, not minimized or hidden in the tray.
- **A damaged archive no longer closes the window on Linux.** An error inside a WebAssembly program, such as the archive reader or a board's library, ended the whole window. It is now reported like any other error.
- **An open folder with an unusual `.asar` file no longer freezes the app on Linux.** A file with this ending that is not a real archive stopped Persephone as soon as it appeared in a watched folder.
- **A page that follows a moved file shows its current text,** also when another program changed the file right after the move.
- **A page you just switched to no longer takes the keyboard from the open new page list,** so what you type stays in its filter.
- **No error message for a missing file icon.** On Linux, a file type without a system icon could show "Failed to get file icon". The default icon is used.
- **A failed download names the reason only.** The message no longer shows the path of a temporary file, and says when a folder with that name is in the way.
- **Boards record again after a quick cancel.** Starting a capture right after cancelling one that was still opening could leave it silent, with no error.
- **Pages opened from Incognito or Tor pages are not saved.** Source, images, links and other pages taken out of a private page now last only until Persephone closes.
- **Agents can't see private pages in the network log.** Incognito and Tor requests are no longer listed there.
- **Private pages keep more to themselves.** The usual link hints in Tor and proxied pages no longer make your computer look up site names outside the proxy. Text copied in Incognito, Tor and session-only pages stays out of clipboard history, and your Incognito links no longer open in a page an agent opened.
- **Clearing or deleting a browser profile removes its search history too,** and an open page of a deleted proxied profile stays on its proxy.
- **Only your click starts Cinema mode,** never the page itself.
- **Boards' `content.open()` follows their permissions.** It now respects the internet-only network permission, reads a download from an Incognito or Tor page through that page's session, and needs full file access for Mneme documents the board was not opened with (bridge `1.80.0`).
- **Sign-in data stays with its site on redirects.** `Authorization` and cookies are no longer sent when a request is redirected to another site.
- **`.env` files are never published.** Boards, toolsets and site extensions leave them out in any letter case; one already tracked blocks Push and Release until deleted or renamed.
- **Markdown from the web can't load local files.** Mermaid diagrams in it show as code.
- **Links with percent codes work in Markdown.** Links and images containing codes like `%20` now open and load correctly.
- **Programs are no longer picked up from the current folder.** Terminal, Tor and VLC paths in Settings must be a name on `PATH` or a full path.
- **A file that can't be read is no longer an empty page.** It shows the reason and **Retry**, and can't be saved over. Scripts and agents see `page.loadError`, and reading or writing `page.content` of such a page throws.
- **Saving inside archives is safe.** Entries saved at the same time all keep their edits, and an archive is fully saved or unchanged; a save that can't be done safely is refused and the edit stays in the tab. A damaged archive shows an error instead of an empty tree.
- **Names with `!` work,** and `file://` and relative Markdown links to network shares open.
- **Drafts and encodings.** A log that never pauses is still kept for restart, and a file converted to UTF-8 by another program is read and saved as UTF-8.
- **Pasted cURL commands open the right address** when they have options that take a value, such as `-u`, `-o` or several `-d`.
- **One large file no longer stops a TypeScript project from loading.** It is skipped and named.
- **Large non-ASCII text from agents arrives intact.** Big writes over MCP could damage characters outside plain English; output from processes and services is decoded correctly too.
- **Script errors show their name and line again.** The line counts from the start of the script or selection you ran.
- **Paths in Cyrillic, Greek or CJK open.** This covers links to folders, boards, toolsets and wikis.
- **`localhost:3000` and `myserver:8080` open from the URL bar.** They are treated as addresses, not as searches or unknown schemes.
- **Automation clicks no longer hit the neighbour.** When a page or toolbar shifts just as the pointer arrives, a click from a script or an agent now follows the element. The "Element is clipped by body" error now names what really covers it.
- **A page dialog you answer yourself no longer blocks automation** on that browser tab.
- **Emptying a CSV in the Grid keeps its header row.**
- **A cell edit in the Grid changes only that cell.** The rest of the file stays as it was: spacing, line breaks, number spelling, CSV quoting, blank lines, short rows, repeated or empty CSV headers and large numbers. The Grid is read-only while it can't read the text or the file is locked.
- **The Grid keeps your CSV delimiter.** The **CSV Options** button shows it, detection ignores quoted text, and a delimiter you choose stays with the document.
- **The Grid shows columns that were missing.** A JSON or JSONL key found in only a few rows is now a column (up to about 1,000; the status bar counts the rest). A new row in a list of plain values or arrays is a value or an array.
- **A failed editor switch keeps your document** and its unsaved edits, and a change made in Env Vars or the Log view just before switching is no longer lost.
- **Text typed while an editor switch loads is not lost.** Persephone asks what to do with it.
- **A web image comes back after a restart.** If its address no longer works, the page shows the cached copy.
- **Markdown search keeps the current match** marked when the file or the theme changes.
- **Rows added in the Grid survive Compare mode.**
- **Grid edits land in the right cell.** Typing in a focused cell that is scrolled out of view, pasting a block with empty cells, and editing while the rows change no longer lose or misplace values. Text that is not a number becomes `0` in a number column.
- **Agents get an error instead of a false success.** A path to something that isn't declared, a call that can't run and an assignment that a board or page refuses are now errors that say what is available.
- **Agent callouts appear above dialogs,** and pointing at a hidden control says so instead of flashing.
- **The web-app test runner can't pass by mistake.** Un-awaited calls, wrong-type matchers, test files that can't load and empty selections now fail, so a suite that was green may turn red. Tests an aborted run never reached are kept for `--rerun-failed`.
- **A damaged data file is no longer lost.** Settings, open tabs, trusted boards, board storage and other data files are written safely; one that cannot be read is kept as a `.bad` copy and you are told, and one locked by another program is not overwritten. A setting changed in the app and another in the file at the same moment both stay.
- **A file its editor can't load opens in the Text editor** with a message, and `Ctrl+S` and the close question work while an editor switch is still loading.
- **Link actions change the link you chose.** Files whose links have no ids, and two links with one address, work; a category no longer shows links of categories with longer names; clearing an image saves.
- **Link categories behave safely.** Moving one asks first, **Delete** and **New File** are no longer offered for it, and items dropped on **All** go to the root.
- **Importing links keeps each link's target editor,** and a cancelled import changes nothing.
- **Folders and searches say when they fail.** Folder pages and trees show the reason with **Retry** instead of looking empty, a failed file search shows its error, and pasting items into the folder they are already in says so.
- **Git diff never puts another revision into your file** when a revision loads late or after Undo.
- **Git Reset touches only the selected files,** also for names with `[ ]`, and refuses when a folder or
  junction that took a file's place holds something you did not select.
- **Failed Git commands are reported as failed,** including a commit stopped by a hook and a pull that
  leaves conflicts.
- **Git lists are correct.** Merge commits show their files, renamed files and non-English names are listed
  properly, and a staged rename can be unstaged.
- **Git Tree keeps the loaded history** when you save a file, and shows a message when a repository cannot
  be read instead of an empty list.
- **Commit works on a detached HEAD,** and can be retried after a failed commit on a new branch.
- **Dragging to copy inside Explorer asks before it overwrites.**
- **Explorer delete, copy and move spare other files.** Delete permanently no longer deletes what junctions point to, two items with one name no longer overwrite each other, links in a copied folder are skipped and named, and an incomplete move keeps the source.
- **Back and Forward open the right file after Save As or rename,** and an archive entry renamed from its tab stays editable.
- **Text that can't be read exactly isn't silently changed.** Files above 20 MB open in their own encoding, and saving over bytes that are not valid text asks first.
- **Changing a Grid column to "number" keeps other values.** Only values that are wholly a decimal number are converted, you are asked about the rest, and large numbers stay exact.
- **A locked board settings or variables file gives an error, not empty values.**
- **The Script Panel no longer overwrites a newer library script** without asking, and shows changes made on disk.
- **A failed window recording is kept** for 7 days, and the message names the file.
- **Replacing or removing no longer loses your folders.** A board download from Board Info that replaces an existing folder keeps that folder until the new board is in place. Removing a toolset or site extension that you published from your own folder only unregisters it; the folder stays.
- **Pasting an item onto itself through another tree no longer deletes it.**
- **Toolsets and site extensions from catalogs can be released and removed.** The Release dialog takes release notes, a failed update goes back even offline, deleting a folder by hand no longer blocks the catalog, and changing the site extensions folder no longer leaves installs stuck.
- **A failed board download, install or update leaves nothing half-finished,** and every installed board can be renamed and uninstalled, also after its catalog drops it.
- **Proxy and Tor pages stay on their route.** A page loads nothing until its route is set. Site action results no longer leave it: a link opens as a tab of the same page, videos and link lists are refused. A Tor page can no longer open services on your own computer (`localhost`).
- **Permission bars keep working.** A bar stays while the page changes its address without loading a new page, and one from a page that is still loading works. Saved site permissions of a profile with capitals, spaces or non-English letters in its name can be listed and revoked again.
- **Pop-up windows with unsaved changes can be closed.** Closing one asks once, and **Allow** in the blocked-popup bar now also covers blocked pop-up windows.
- **A page can't get extra automatic downloads by reloading itself,** and the **×** on a failed or cancelled download removes only that row.
- **Agents no longer lose the result of a slow call.** A tool, script or command that takes longer than
  about 25 seconds, or stops at a dialog, returns an id to read the result with, and a long script result
  can be read in full without running the script again.
- **Scripts return their last expression in any layout,** syntax errors give a line and column, and
  scripts that overlap each keep their own `ui`.
- **MCP Inspector keeps servers apart and stays connected.** Saved servers with the same command and
  other arguments are separate, arguments can be quoted, a warning no longer ends the connection, and long
  lists are complete. An agent whose MCP session expired now starts a new one.
- **Starting and quitting keep your windows.** Starting the app twice in quick succession no longer loses the other windows, a cancelled quit leaves the app usable, and quit no longer hangs on a failing part.
- **A failed tab move keeps the tab.** If another window can't take it, the tab stays or comes back with its text; moving the only tab keeps its window until the new one has it.
- **Closing a window is safer.** One that is still saving, or finishing a recording, is given time, and closing to the tray while tabs load no longer leaves them unloaded.
- **The last navigation wins.** Two quick opens in one tab show the later one, and text typed while a file loads is asked about before it is replaced.
- **Reloading a window ends what its scripts and boards started,** such as running commands and watches. A busy board stays busy.
- **A second launch reads `--profile` in any position.**
- **A failed update check is tried again,** and a running app checks daily.
- **File errors are reported.** `app.fs.delete` and `app.fs.mkdir` now fail when they can't do the job, and **Link Script Library** says when it can't use a folder.
- **More dialog fixes.** The file-already-exists question can be answered with the mouse during a transfer, and `Ctrl+Enter` saves from the title field of Edit Link.
- **Accepting a board's permission change keeps your remembered files and folders.** The dialog says how many.
- **A search says what it could not read,** and one unreadable file or folder no longer stops it.
- **The Tor port setting takes effect.** It is written to the `SocksPort` line of `tor/torrc` when Tor starts.
- **A long-paused video can be continued,** also after more than 30 minutes.
- **Clipboard history stores only the copy it was told about.** A copy replaced before Persephone read it is skipped, so one marked as not to be stored no longer slips in.
- **Browser automation rejects unknown keys.** `pressKey`, `keyDown` and `keyUp` fail on a wrong key or modifier name; names work in any case (also `Ctrl`, `ControlOrMeta`), `+` can be pressed, `Shift+1` types `!`, and held modifiers apply to clicks, wheel and drags.
- **Check, drag and element screenshots are reliable.** `check()`/`uncheck()` wait for the control and use its label at once, you can drag to a target outside the view, and an element screenshot waits, scrolls to the element and shows the right area; a missing element is an error.
- **Automation keeps waiting while a page changes.** `waitFor` and `role=` actions go on while the page re-renders or navigates.
- **A snapshot no longer breaks other waits and history.** Response waits and a board's console history keep working after `snapshot()`, the history survives a board reload, and bodies of responses in cross-site iframes are returned.
- **A delayed one-time route no longer reaches the real server.**
- **`waitForURL` honors `waitUntil` when the URL already matches,** also with a `#hash`.
- **Snapshots say what they do with field values.** `snapshot()` shows them, with password fields masked; `values: false` leaves all of them out.
- **Short clipboard text no longer garbles test reports.** A web-app test run could change test names and statuses when the copied text was very short.
- **Damaged images open in the Image Viewer** and no longer disturb saving the session when you close the app.
- **Compare mode no longer marks a file as modified when it changes on disk,** keeps the file's line endings, and a locked right side is read-only.
- **A board on a file keeps its page state after a restart** (`persephone.pageState`).
- **Letter shortcuts work with non-Latin keyboard layouts,** such as Ukrainian or Greek, in Markdown, the browser, file trees and boards.
- **Links to headings in Cyrillic and other scripts work** in Markdown; older links still work.
- **Board text settings no longer lose characters** while you type, and a failed save keeps your text and shows a message.
- **Failed Browser Profiles actions and path fields in Settings show a message.**
- **`persephone.var.show()` shows the variables editor** also when the file is already open as text.
- **Terminals survive heavy output.** A flood of output, also while its page is away or reconnecting, no longer ends the terminals, and an agent can run commands in a reconnected one.
- **The terminal leaves your shell alone.** Your prompt, `$?` and exit codes, the Enter key and history behave as usual, and PowerShell works under Windows' default execution policy.
- **Terminal links and endings.** Links with their own text open and show the real address on hover, the exit message comes after the last output, and **Restart** keeps the terminal's place and folder.
- **Watched files and folders come back.** Open files, Explorer, the script library and Git views follow a folder that was deleted and made again, or a network share that went away and returned.
- **A damaged or locked window-size file no longer stops the start.** Persephone uses the defaults and tells you.
- **A crashed window loads again when it is shown,** instead of staying blank.
- **A lost microphone is reported.** Voice typing and Transcript say so, and dictation still transcribes what you said.
- **Making Persephone the browser takes effect at once** and no longer leaves a `$null` file behind.
- **Boards hold up less and recover more.** A slow board service stop no longer delays other boards, an open file of a board's provider notices changes again after its service restarts, and a board behind a junction uses its own remembered files and folders.
- **For board and script authors:** bridge `1.90.0` says why an audio capture can't open and closes one that loses its microphone. `app.fs.watch` no longer ends when the path is deleted: it reports `deleted`, waits, and sends `rescan` when the path is back.
- **The Log View keeps every line.** Lines that another program or a script adds or changes are no longer missed or written over, a line that can't be read is named below the list and hides nothing, and grids of scripts follow new data and columns.
- **Scripts have the members that agents see.** `highlight()` and `elements` work on editors, the tab, the sidebar, the editor switcher and compare mode, and so do `page.panels.explorer` / `search` / `boards` / `git`. Agents and boards are refused these on private pages.
- **Script results keep `BigInt`, `Map` and `Set`,** and a worker can read values through `proxy` (`await proxy.count`).
- **Automation keys and typing reach the right element.** Keys go into the cross-site iframe that was named or has the focus, `type` and `clear` wait for a read-only field and then say so, a stale ref fails at once, and `keyUp` reports the released modifier.
- **Automation waits end when they should.** `waitForNavigation` follows a page that is still loading with a loaded iframe, a blocked page or frame no longer makes a wait overrun its timeout, and navigation results keep the `#fragment`.
- **MCP Inspector sends arguments as the schema types them,** encodes resource template values, shows structured results and names failed lists. Turning the MCP server off and on quickly no longer leaves it off.
- **Web-app test runs say what happened.** A crash of the tested app is reported at once with its exit code, and `--rerun-failed` keeps saved failures that did not run.
- **Opening from a terminal or Explorer works for more names.** A relative name on a network share and a `file:` address now open.
- **A screen snip always ends cleanly.** Cancelling with `Alt+F4` or a failure brings the windows back, a failure shows a message, and dragging past the left or top edge captures exactly the marked area. A file copied to the clipboard keeps a space at the start of its name.
- **Mneme documents with any name open.** Names with a space, brackets, `#` or `%` open from the tree, search results and links, and old links keep working.
- **Mneme search and service are sturdier.** A large `topK`, a filter over a very large root, a folder name with `_` in a filter and a quick second save now work. Mneme listens only on this computer, Persephone shows why it did not start, and it stops when Persephone is gone, also after a crash.

---

## Version 5.0.25

### New Features

- **The Boards panel discovers local boards.** Folders directly inside an Explorer root's `.boards` folder appear when they contain `board-manifest.json`; opening an untrusted board still asks you to review its permissions.
- **Quickly switch between chosen dark and light themes.** Set either default from a theme tile's context menu in Settings, then apply it from the header's quick settings. The two slots are independent and can point to the same theme.
- **Keep the display awake from quick settings.** Turn on an app-wide request for the current run without needing video playback; the header trigger turns orange while it is active.
- **Saved site extensions can block matching browser requests.** Declare block-only request rules in an extension manifest; the Trust bar lists each pattern, and rules apply to later requests on the extension's HTTPS hosts.
- **Git works without a separate installation:** Git integration is on by default and Persephone includes Git. Working-copy features use a suitable system Git when available or the bundled Git, with a selector and status in Settings.
- **Published boards install and update from Git releases.** Board Info lists releases, branches, and commits, shows local changes, and lets you discard tracked edits. Check out a branch or commit to pin a board, then use **Back to the latest release** to resume stable updates.
- **Publish, push and release boards from Board Info.** A local board can be published to a registered Git catalog (folder `boards/<id>`, files reviewed first, data and logs left out by default) and becomes a Git board where it is, keeping its trust and data. **Push** sends later changes and **Release** bumps the manifest version and pushes the commit with its `<id>-v<version>` tag. Changes someone else made to other files of the board are brought in first; a protected branch gets a pull request on GitHub.
- **Share boards, toolsets, and site extensions through Git catalogs.** Add repositories in Tools & Editors **Search**, where the repository list filters Boards, Tools, and Site extensions results by source. Publish and release toolsets and site extensions alongside boards, and add the same repository on another computer to install them there. See [Catalog Repositories](./catalog-repositories.md).
- **Boards can set a clean title for their page.** A board can show a title that reflects its current view; clearing it restores the board name. File and folder pages keep their source title. Placeholder pages no longer show a misleading content-source badge in the footer.
- **Markdown blocks have a hover toolbar.** Code blocks, Mermaid diagrams, images and tables show Copy and Open at their top-right corner. Table Copy pastes as a formatted table into Word, Teams and Outlook and as cells into Excel; **Open in Grid editor** shows a table in a grid page. Code-block Copy keeps line breaks.
- **Expand or collapse all Markdown sections.** Documents with `<details>` sections get Expand All Sections and Collapse All Sections buttons in the toolbar, including nested sections.
- **Terminal sessions stay with their page.** Move a Terminal page to another window or reload the board and supported providers reconnect the running session with its screen and scrollback. Closing the tab or page still ends it.
- **Agent Chat can open Claude sessions in your terminal.** Choose **Open in Terminal** for a supported session to resume it in your configured terminal at its working folder; the board transcript continues following the terminal session.

### Improvements

- **Browser init scripts and the page clock are test powers.** Agents can use them only on pages they opened or adopted for a test run, like request routing.
- **Pop-up windows need a fresh click to open more windows.** A pop-up can no longer open further tabs or windows just because it gained focus.
- **Private downloads stay private.** Downloads from Incognito and Tor pop-ups show only in their own page, and one that cannot be tied to its page is cancelled with a notice.
- **Test runs ask before using your pages.** The first time a web-app test run wants test access to a page you opened, Persephone asks you once per run. Pages in the runner's own window do not ask.
- **Agent scripts stay out of private pages.** Scripts an agent runs (script execution, `runScript()`, a board's `persephone.call`) are refused on Incognito and Tor pages you opened, and screen automation refuses while one is visible. Your own scripts are unaffected.
- **Scripts see the page's current editor.** A script's `page` follows an editor switch or navigation, and `app.call()` now says clearly that it cannot resolve `windows`, `main` or `guides` paths.
- **Process lists hide private pages.** Incognito and Tor pages show as `[private page]` in the process list that AI agents can read.
- **The launcher pipe opens only real boards.** A request to open a board window now needs a folder with a board manifest.
- **Text and dialogs are easier to read.** Plain text and Markdown pages no longer flag ambiguous or invisible Unicode characters or highlight every copy of the word under the caret; code pages keep those aids. Centered dialogs stand out more clearly with an accent edge and shadow.

### Bug Fixes

- **A test that keeps its process busy no longer fails with "fetch failed".** In web-app tests, a call made after long blocking work (more than about 5 seconds) now reaches the app.
- **Board Info pages survive a restart.** A Board Info page no longer comes back as an empty tab after the app restarts.
- **Board tree pages show their name.** A tree a board opens in its own page shows the tree's title on the tab instead of "Empty".
- **CSV columns keep their header order.** Number-like column names such as `2024` no longer jump to the front of the grid.
- **A failing one-line script runs once.** A script written as a single expression that failed while running was run a second time, repeating anything it did before the error.
- **Fullscreen web video covers the whole window.** A video switched to full screen in a browser page is no longer hidden behind the page tabs.

---

## Version 5.0.24

### New Features

- **Boards can open from a link:** a trusted board can claim a URL scheme such as `db:`. Clicking `db://...` in Markdown, a grid, another board or a web page (after the usual per-site consent) brings that board forward and hands it the link to validate: the page already open in the clicking window, else the one in the window you used most recently (a minimized window is restored), else a new page. The trust dialog lists the schemes a board claims. Bridge `1.70.0`.
- **Boards can provide Explorer trees:** browse remote folders, open files in Persephone, transfer items between supported trees by drag and drop or copy/paste, and download board items to a local folder. Remote folders refresh automatically when the board supports folder watches. Writable remote trees offer **New File**, and files opened through a board provider show its source icon in the editor status bar. Read-only trees remain available as copy sources.
- **AI agents read about half as much text to find their way around.** The member lists and help an agent receives through the MCP `call` tool were rewritten to roughly half their size, without removing anything an agent can do. Longer detail is now one `<member>.$help` away, the automation members shared by browser pages, boards and the app window are sent once per session, and long child lists are capped. ai-vision `1.6.1`.

### Bug Fixes

- **Boards can read the app documentation through `persephone.call()`.** `guides` paths now return the guide tree, pages and search results instead of failing with "no AiVision descriptor". `windows` and `main` are available only to MCP agents and now say so.
- **A grid that loses focus no longer looks focused.** The selection outline of an unfocused grid now fades toward the background (dim grey in dark themes, light grey in light ones) instead of the muted text colour, which in Persephone's dark theme was brighter than the focused accent. A single click on a file icon in an unselected row also selects it now. av-grid `2.14.1`.
- **Start Mneme also enables it when it is off.** If Mneme is already enabled but stopped, the button restarts the service.
- **Browser text pages in dark themes:** plain-text and JSON pages now show a readable page background instead of a blank white screen.
- **Board editors open again after following a link in Persephone's window.** Edit Image (Excalidraw), a new theme in Settings, and other board-provided editors no longer report "not installed" until a restart.
- **The bookmark star in the browser URL bar lights up again** for pages that are already in your bookmarks.
- **Linux shutdown is more reliable.** Persephone no longer aborts when the whole process group receives `SIGTERM`, such as during logout or `systemctl stop`.

---

## Version 5.0.23

### Linux release

- Linux is available as an x86_64 `.deb` from GitHub Releases. Ubuntu 26.04 LTS with GNOME is supported; Debian 13 was install-checked; other distributions are untested. Install with `sudo apt install ./persephone-<version>-linux-amd64.deb`. No AppImage, Flatpak, Snap, apt repository or automatic updates.
- Update checks notify only. **Download** opens the matching Windows setup or Linux `.deb`; **Open release page** is the fallback. Linux browser cookies use GNOME Keyring, Widevine is L3 without VMP, and some services may refuse playback.

---

## Version 5.0.22

### Improvements

- **Web-app tests keep running when nobody is watching.** Tests run at full speed on a locked
  screen, in a window on another Windows virtual desktop, or in a minimized window: the test window
  keeps drawing, timers run normally, and screenshots stay current. Windows-only `--desktop
  <number|name>` opens the test run's windows on another virtual desktop without switching yours.
  Linux workspace placement and visibility are unavailable. Tests that need the real desktop (the
  Windows clipboard, file dialogs) declare `requires: ["desktop"]` and are skipped with a reason
  while the session is locked. Agents are told when session lock events are delivered.
- **Web-app tests can reuse a named window.** Attached runs can name a normal window and reuse it
  with `--window name:<name>` or `--window-name <name>`, keeping a signed-in browser session between
  runs.
- **Test runner details:** `ctx.waitFor` can retry transient read errors, captured downloads report
  their MIME type and a redacted URL, and `--summary-only` keeps run summaries compact.
- **Web-app test runner reads whole values by default.** Explicit caps still truncate ordinary
  results; a truncated `storageState()` read reports how to raise its cap.

### Bug Fixes

- **Browser automation works again in the installed app.** In 5.0.21, actions that check whether an
  element is visible, such as a double-click, failed with `ReferenceError: Wn is not defined`.
- **Board toolbar buttons no longer vanish after a board loads.** A board that set up its toolbar
  early while loading (Agent Chat, for example) could show its buttons for a moment and then lose
  them until the next reload.
- **Browser automation label locators ignore nested control text.** A wrapping label such as
  `Show:<select>…</select>` now matches its select by `Show`, not by an option's text.

---

## Version 5.0.21

### Improvements

- **Browser automation has richer locators and reads.** Browser pages, boards, and the app window accept role, label, text, and other selector engines, chained locators, state and text reads, and page predicates; site models can return clickable element refs.
- **Web-app regression tests:** wait for changing UI with `ctx.expect.poll`, bound an attempt with
  `--test-timeout` or its per-test `timeout` option, and share setup and cleanup through file hooks.
  Prepare pages with document-start scripts and a fake clock, save or apply browser storage state,
  capture downloads, route requests, and use a page-scoped clipboard: once armed, copy, cut and paste
  on the page stay inside it and never read or overwrite your Windows clipboard.
- **Browser automation follows pointer state more closely.** Hover-revealed controls can be exposed
  before clicking, clicks that never reach the page are reported, and scripts can hold and move a
  pointer button while inspecting the page. Test cleanup releases held buttons and keys, and page
  models stay available during same-document SPA navigation.
- **Drop a folder to browse it:** dropping one folder from Windows Explorer onto Persephone now
  opens a new page with the Explorer panel rooted at that folder. Dropping several files or folders
  still opens a link collection page.

### Bug Fixes

- **Clicks and typing reach browser pop-up windows reliably.** Agent and test input sent to a
  pop-up right after it opened, or while it was behind another window, could be lost while the call
  still reported success. Input now waits until the pop-up is in front and has drawn.
- **Test runs always finish.** Stopping the test app no longer waits forever when the app or one of
  its helper processes does not exit, and end-of-test cleanup retries once when a menu or dialog the
  test opened appears during cleanup.
- **Attached test runs no longer close your pages.** With `persephone-test.exe --attach`, the
  cleanup after each test closed every page that had appeared in the window during the test,
  including pages you had just opened yourself, and answered your own **Unsaved Changes** prompt with
  **Don't Save**. Attached runs now close only pages the test opened with `ctx.openBrowser` and leave
  your dialogs alone.
- **Browser: the URL bar can't be dressed up, and full-screen pages are labelled.** The URL bar no
  longer shows a `user:password@` part, shows the site's host in the stronger colour with the path
  dimmed (a long path or host can no longer push the real domain out of view), and marks plain-HTTP
  sites **Not secure**. When a page goes full screen or hides the mouse pointer, a notice names the
  site and the `Esc` key. A web page that opens a link in a board now asks first (once per site and
  link type, until restart), and only right after you click or press a key.
- **Copied cURL commands are safe to paste.** The cURL commands in **Show Resources** quote the
  address, method, every header and the body, so a page-chosen header can no longer run a command in
  your shell; entries with control characters are left out.
- **Dragging from a web page can't pose as a Persephone item.** Persephone's own drag-and-drop
  (links, tabs, Explorer items) now accepts only drags that started in the same window, so a page
  cannot forge one to move or import local files.
- **Browser: sites ask before editing your files, and embedded frames don't inherit
  permissions.** A site that wants to edit files in a folder you picked, view a folder's files, or
  save to a file now shows the permission bar with the path; picks of drive roots, your user folder,
  AppData, Windows or Program Files are refused, as in Chrome. An iframe from another site can no
  longer ask for notifications or external links, or use the notification permission you gave the
  page around it.
- **Browser: pages can no longer open local files or `data:` documents in a tab.** **Open Link in
  New Tab**, `target="_blank"` links and `window.open()` now open only web addresses, as in Chrome,
  and **Open Image in New Tab** refuses local images. Local files and `data:` URLs still open when
  you paste them into the URL bar.
- **Browser: Incognito and Tor pages no longer leave traces on disk.** Their pages are not saved
  with the window and do not reopen after a restart, their search queries are neither saved nor
  suggested in normal pages (and normal search history is not suggested in them), and their
  downloads appear only in their own page's Downloads list, not in normal pages or the saved
  recent-downloads list.
- **Browser: Tor and proxied pages no longer leak around their route.** Pop-up windows of a Tor or
  proxied page now get the same WebRTC restriction as the page; a closed Tor page's session stays on
  Tor instead of switching to a direct connection; Tor, Incognito and proxied pages never send a TLS
  client certificate; site-extension `fetchText` requests use the page's own route; and a page's
  favicon or clicked thumbnail pointing at a local file or network share is ignored. Markdown opened
  from the web shows only web images, and the bookmark favicon download no longer follows a page to
  another host on your local network.
- **Browser: pages can no longer flood you with windows, downloads or dialogs.** As in Chrome, a page
  opens a tab or pop-up window only right after your click, pop-up windows fit the screen and show
  their site in the title, and **Allow** on the blocked-popup bar now applies to that tab's site only
  instead of every page. A page gets one automatic download; more need a click, Save dialogs come one
  at a time, and a download waiting for its Save dialog pauses at 32 MB. Alerts appear one at a time
  with an option to stop more, the "Unsaved changes" question no longer freezes Persephone while it is
  open, and very long page titles are shortened.

---

## Version 5.0.20

### New Features

- **Board data per profile:** a board's background service now gets its own data folder from
  Persephone (`PERSEPHONE_BOARD_DATA`). The default profile keeps `%LOCALAPPDATA%\Persephone\board-data`;
  a named profile (`--profile`) and test runs keep board models and data inside the profile's own
  folder. Nothing is moved or deleted. Translate, Agent Chat and the speech boards use it.
- **Clearer board permissions:** the trust dialog now says that a board's background service, and any
  program a board starts, can use your files and the network whatever the board's other permissions.
- **More for agents over `call`:** `pages.openFolder(path)` opens a folder in its editor,
  `pages[i].save()` saves any page with content, `window.screen.pressKey` reaches the app's own
  window shortcuts as a real key press does, interactive snapshots name icon buttons and tree rows
  the way you see them, and `$help` shows what each method returns.
- **Web-app regression tests:** Write `.test.mjs` checks for a web app and run them with
  `persephone-test.exe` in a Persephone profile, reusing a logged-in browser profile. Reports,
  screenshots, console output, and network logs help diagnose failures. See [Web-app regression
  tests](./agents/web-app-tests/index.md).
- **Downloads in web-app tests:** in an app launched by the test runner, a browser download no
  longer opens the Save dialog that a test cannot answer. It is saved to the profile's
  `test-downloads` folder and its path is listed in `app.downloads`.
- **HTTPS in web-app tests:** an app launched by the test runner accepts a self-signed certificate
  whose SHA-256 fingerprint is listed in `PERSEPHONE_TEST_TRUSTED_CERTIFICATES`, so tests can use a
  local HTTPS server. Other certificate errors, and every certificate error outside a test run, are
  still rejected.
- **URL patterns over `call`:** `waitForURL` and `waitForResponse` accept `{ regex, flags? }` where a
  script would pass a RegExp, because a `call` carries only JSON.
- **Fake board catalog in web-app tests:** an app launched by the test runner reads the published-boards
  catalog from the loopback URL in `PERSEPHONE_TEST_BOARDS_CATALOG_URL` and never from GitHub, so catalog
  install, update and roll back can be tested offline. Outside a test run the variable is ignored.
- **Board data stays in the test profile:** in an app launched by the test runner, `%LOCALAPPDATA%`
  points at the profile's `test-local-app-data` folder for the app and every process it starts, and
  board processes also get a profile-local home, Claude and Codex settings and a `PATH` without your
  own command-line tools. Boards never read or change your own data during a test. Outside a test
  run nothing changes.
- **Assigning properties in web-app tests:** `ctx.set(path, value)` assigns a writable call-tree
  property, such as a board model's `searchText`. Assigning through `ctx.app` used to do nothing
  silently; it now throws and names `ctx.set`.

### Bug Fixes

- **Text editor find box colors:** the find box, suggestion list and hover popups in the text editor
  used Monaco's own gray instead of the current theme's colors. They now match the theme.
- **EPIPE error dialog on exit:** Persephone no longer shows a main-process EPIPE error dialog when
  the console that started it has closed.
- **Error codes over `call`:** a call that failed through the MCP `call` tool reported only its
  message, so an agent could not tell `no-handler` from `rejected`. A coded error from any part of
  the app now reads `Error [<code>]: <message>`; an error without a code is shown as before. Web-app
  tests see the code as `error.code`, and `app.call()` in a script throws an error that keeps it.
- **Board on/off settings could not be found by name:** a board's checkbox and folder settings on
  the Settings page had no `data-name`, unlike its text, number and choice settings. They now carry
  `board-setting-<id>` like the others, so automation and tests can address them.
- **`call` results with a `pending` field:** a value that happened to contain `pending: true`, such
  as a board model's status object, was reported as "script execution is still in progress" and
  could not be read. Only a running `script.execute` is reported as pending now.
- **Environment Variables editor kept the last edit:** closing the Environment Variables page right
  after changing a value and choosing Save in the unsaved-changes prompt saved the file without that
  change, and a close with only that change did not prompt at all. The pending change is now written
  before the prompt, as the Links editor already did.
- **Clicks on elements inside a scrolled panel:** `window.screen.click` and the other trusted actions
  scrolled an element into view only when it was outside the window. An element clipped by a
  scrolling panel (for example a button low in the Settings page) failed with "covered by" its own
  panel until the timeout; it is now scrolled into view and clicked.
- **Board automation during a reload:** while a board was reloading (for example after accepting the
  permissions-changed dialog), `pages[i].editor.reload()` failed at once with "Board frame not ready"
  and a frame call such as `evaluate` could hang. Reload now starts without needing the old frame,
  automation waits for a loading frame, and a call cut off by the frame being replaced is retried on
  the new frame or fails promptly.
- **Capability `open` results in `$help`:** the `Returns:` line of a capability's `open` method now
  shows the `{ pageId?, result }` envelope the call returns, not only the inner result.
- **Opening a board twice:** `boards.openBoard(root)` opened a second tab for a board that was
  already open. It now switches to the board's existing tab, as documented.
- **Demo board settings on a fresh profile:** a board created with `boards.createDemoBoard` (or the
  New board dialog's Demo template) lost the template's author when no default board author was
  set, so the Demo board's own settings were rejected with an error notification. The template's
  author is now kept unless a default author is configured.
- **Error-like strings in web-app tests:** a test step whose result was a string starting with
  `Error: ` (for example a page returning `String(error)` from `evaluate`) was reported as a failed
  call. Only real call failures fail a step now.
- **Board services over `call`:** `boards.requestService`, `boards.startService` and
  `boards.stopService` were available to scripts but missing from the `call` tree.
- **Held keys in browser automation:** `keyDown("Shift")` (or Control, Alt, Meta) was forgotten by
  the next `pressKey()`, so `keyDown("Shift")` + `pressKey("b")` typed "b" instead of "B". Held keys
  now stay down until `keyUp()`.
- **Typing into a page just opened by an agent:** a new browser page focused its URL bar 100 ms after
  opening, even when it had already started loading a page, so text that `type()` sent right after
  opening could land in the URL bar. The late focus is skipped once a page is loading, and a trusted
  click (and `pressKey()` without a target) focuses the page first, as a real click does.
- **Site action URL results:** a site-extension action returning `{ kind: "url" }` that opened as a
  new tab of the same browser page reported `not-current` although the URL had opened; it now reports
  `opened`.
- **Browser page queries over `call`:** `getText`, `getValue`, `getAttribute`, `getHtml` and `exists`
  worked in scripts but were missing from `pages[i].editor` in the `call` tree, although the guide and
  `$help` pointed agents at them. The `select()` help also wrongly said it hit-tests the pointer.
- **Browser `reload()` for agents and scripts:** `pages[i].editor.reload()` returned before the page
  had reloaded, and on a page that was still loading it stopped the load instead of reloading. It now
  always reloads and waits for the reloaded page, like `back()` and `forward()`, returning its URL
  and HTTP status.
- **Downloads popup:** a finished download could keep showing the size it had at its last progress
  update instead of its full size, and scripts read the same stale byte count from `app.downloads`.
  While a download was running, the popup rebuilt its rows on every progress update, so a click on
  **Cancel** could be lost; the rows now update in place.
- **Link editor Tags and Hostnames panels:** after a link was deleted or edited, the tag and hostname
  lists kept their old entries and counts until the panel was opened again. They now follow every
  change, including in the browser's bookmarks drawer.
- **Web-app test cleanup:** a test that left a page with unsaved changes, a dialog, or a popup menu
  open made every later test in the file fail at its start. Cleanup now discards the test's own
  unsaved pages, dismisses a leftover dialog or menu (the test that left it is reported failed), and
  also closes workspace pages a test opened.
- **Mneme status error on stop:** stopping Mneme while the Mneme page was still loading its status
  showed a "Mneme status failed: Connection closed" error. A request cut off by the stop is no longer
  reported.
- **Agent file access over MCP:** `call` on `fs.read`, `fs.write`, `fs.exists` and the other `fs`
  methods ran nothing and returned a "function" placeholder instead. Agents can call them again.
- **Named profiles kept some data in the default profile:** a `--profile` instance read and wrote the
  default profile's window position, board and site-extension trust, site permissions, download and
  UI preferences. Each profile now keeps these in its own folder.
- **Clipboard history limit:** setting `clipboard.max-items` outside 1–1000 through a script or the
  settings file stored the invalid value. It now falls back to 100, as the setting describes.
- **Highlights in the app window:** highlighting a Settings section, page element, or UI control works
  again.
- **Settings scroll-spy:** after clicking an entry in the Content tree, scrolling the panels before the
  jump settled stopped the tree from following the scroll until the next click. It follows again.
- **JSONL in the grid:** a file with a malformed line showed the lines before it as a table, and an
  edit there would save only those lines. The grid now shows only the parse error, as for JSON.
- **Grid Edit Columns:** picking a filter type with the mouse closed the Edit Columns popup without
  applying the change. The choice now stays in the popup.
- **Duplicate Tab:** duplicating a text page opened an empty tab with no editor. The copy now opens
  in the same editor with the same content, including unsaved changes.
- **Ctrl+Tab order:** `Ctrl+Tab` and `Ctrl+Shift+Tab` moved through tabs in the order they were last
  used, so from the active tab they often jumped to the first tab. They now follow the tab strip.
- **Open Tabs list:** the sidebar's Open Tabs list could keep showing only the pages it listed first.
  Pages opened later were missing until the list was rebuilt. It now updates as pages open and close.
- **App-window drag automation:** `window.screen.drag` on an Explorer file row froze Persephone. The
  row handed the drag to a Windows file drag, which waits for a real mouse release. That drag now
  fails at once with an error that points to the Explorer's own commands, and the app stays
  responsive.
- **Links pages opened as Empty tabs:** **Show Resources** (HTML and Browser), `app.pages.openLinks`,
  site-extension link lists, and several files or a folder dropped on the window opened an `Empty`
  tab with no editor. They now open in the Link editor.
- **Link editor changes lost on a quick close or switch:** a change made in the Link editor less than
  a moment before closing the tab or switching to Text Editor was dropped without a save prompt. The
  tab now counts it as unsaved and keeps it when you switch.
- **Board event feeds stuck on old events:** a board that waited for events with
  `persephone.call("events.wait")` (such as the AiVision Explorer's Events tab) got the oldest
  retained event back on every call and never saw a new one. Each board now waits from where its
  last wait left off.

---

## Version 5.0.19

### New Features

- **Microphone noise removal:** managed microphone capture uses DTLN noise removal, with an
  optional per-device resonance cut in Microphone Audio settings. On Windows, Transcript, voice
  typing, and compatible boards can also cancel computer sound, keeping noise removal when that
  reference is unavailable. Boards can request raw capture through `audio@1`.
- **Page-wide navigation history:** Back and Forward work across page navigation with page-toolbar buttons next to File Explorer, keyboard and mouse shortcuts, and the `page.history` scripting API. Browser webview history remains separate.
- **Mermaid diagram choices:** choose a Classic, Neo, or Hand-drawn look and a Dagre or ELK layout in
  the Mermaid toolbar. Each page remembers its choices; Markdown and Log View diagrams keep the
  Classic look and Dagre layout.
- **Settings help:** Hover over a **?** beside a setting or section, or focus it with Tab, to read
  its explanation. Press Escape to dismiss it. See [Settings](./screens/settings.md).

### Improvements

- **Transcript and voice typing follow default audio devices:** If the microphone or speakers change while recording, capture reconnects to the current default device and continues.
- **Voice Typing stops on transcription inactivity:** an optional timer stops voice typing when the
  live transcription provider sends no new text, even if background noise keeps the microphone active.
- **HLS stream controls:** HLS playback now uses the browser's native media controls.
- **More text files open with the right encoding:** Windows-1252 and BOM-less UTF-16 files are now
  detected when opened.
- **Capability selection:** Unpinned `app.capabilities.invoke()` and board `persephone.capabilities.invoke()` calls honor `capabilities.preferredProviders` and can select any eligible major version. A board's declared `methods.open.timeoutMs` also applies when an app script opens it.
- **Board lifecycle:** Disabling a bundled board makes its open pages unavailable until it is enabled again. Removing a board closes its pages and stops its service; renaming preserves its category pin and position.
- **Board frame cleanup:** Requests fail immediately when board trust is removed, with an `untrusted`
  error. Reloading or changing grants clears that frame's toolbar, status, and mute contributions;
  pending AiVision calls end on reload. Closing a secondary view preserves the main view's items.
- **Board bridge reliability:** Late messages or replies from a replaced board port are ignored,
  stale folder cursors return `invalid-argument`, and service or dialog permission denials expose
  the stable `permission-denied` code while keeping their existing messages.

### Bug Fixes

- **Explorer remembers restored folders:** Expanding another folder no longer causes previously
  restored expanded folders to disappear the next time the Explorer state is saved.
- **Autoload refreshes shared scripts:** Reloading autoload scripts also picks up changes in the
  library modules they import.
- **Relative requires in Script Library modules:** A library module can import a neighbour with
  `require("./helper")` or an ES `import` from `"../utils/x"` again; the target gets the same script globals.

---

## Version 5.0.18

### Breaking change: Notebook moves to a board

**Save all open notebooks before updating, including untitled notebooks.** Install the Notebook board from the catalog to open `.note.json` files; if it is absent, use the `+` install entry. Restored Notebook tabs and old pins are not migrated. Reopen saved files through the board; an unsaved cache may be orphaned.

The dedicated New Notebook entry is gone. Create or open an empty `*.note.json` file, or create a text page, rename its tab to `untitled.note.json`, select Notebook in the editor switch, and save. The board provides its own guides.

The move removes note script execution; HTML, Mermaid, and SVG previews; Monaco IntelliSense and commands; file/link-to-category and note-to-category drag (use the card category field); and content-only Notebook switching. The `INotebookEditor` API and `pages.addEditorPage("notebook-view", ...)` are removed; use the board's `page.editor.app` API.

### New Features

- **Global audio mute for board voice sessions:** Boards can mute Persephone playback while listening. The header indicator shows which boards hold the mute and lets you release it across all app windows.
- **Monitors and full screen for agents:** Agents can list your monitors, move a Persephone window
  to another one (`window.moveToDisplay("largest")`), make the window full screen, and play a
  browser video full screen with `pages[id].editor.fullscreen()`, including videos in an embedded
  player that allows it. A full-screen video stays full screen when the window moves. Opening a
  browser tab with search text, rather than an address, now runs a search instead of showing a blank tab.
- **Site extension actions:** Trusted extensions can add a **Site actions** menu to the Browser URL bar
  and open their results in Persephone. Extensions can separately request limited, cookieless text
  fetches from approved hosts. See the [Site Extensions guide](./site-extensions.md).

---

## Version 5.0.17

### New Features

- **Boards as standalone apps:** a Windows shortcut opens a board in its own window.
- **Editor categories:** organize built-in editors and trusted boards in the **+** menu and the Tools & Editors hub.
- **Browser page zoom:** each browser tab has its own zoom.
- **Separate application profiles:** `--profile demo` runs a second instance with its own data.
- **Recover pages after a restore error:** a page that fails to restore stays available with a **Retry** action.
- **Script folder watches:** `app.fs.watch()` reports local file changes to scripts.
- **Site extensions and agents:** agents trust extensions they build at your request, and may suggest one for recurring site automation.

---

## Version 5.0.16

### New Features

- **Cinema mode:** expand a video across the browser page.
- **Voice typing translation:** `Alt+Shift+V` types your speech in English.
- **Project TypeScript IntelliSense for boards:** completions and errors from a registered project folder.
- **Board toolbar and navigation:** boards can show path breadcrumbs in the page toolbar and open other boards.
- **HTML Preview loads local page resources:** sibling stylesheets, scripts and images of a plain HTML file.

---

## Version 5.0.15

### New Features

- **Speech to text and voice typing:** dictate with `Alt+V` or from Agent Chat once the Speech to Text board is installed.
- **Transcript in the Text Editor:** capture microphone or computer audio into a text page.
- **Translation:** translate a selection, a page or a browser page with the Translate board.

---

## Version 5.0.14

*Maintenance release: bug fixes and improvements.*

---

## Version 5.0.13

### New Features

- **Right-pinned pages:** keep reference pages as header chips that open in a resizable popover.
- **Board bridge 1.42.0:** multi-line board settings, settings for module services, private MCP sessions for board agents, service channels, cross-board service interfaces and footer chips.
- **Agent Session guide:** the `agent.session` v1 contract for streaming, resumable CLI sessions.

---

## Version 5.0.12

*Maintenance release: bug fixes and improvements.*

---

## Version 5.0.11

### New Features

- **Audio Player board:** a music player with a queue, equalizer, crossfade and its own music catalog.
- **Board file routing and watching:** boards can claim file types, follow their source list, and watch authorized files.
- **Open files follow moves:** renaming or moving a file keeps its tab open at the new location.

### Breaking Changes

- **Video Player audio uses native controls:** the visualizer, Next and shuffle moved to the Audio Player board.

---

## Version 5.0.10

### New Features

- **Interface languages:** choose the app language in Settings; 17 built-in translations, and agents can add or fix packs.
- **Translated boards and installer:** boards and the installer follow the chosen language.
- **Locale-aware formatting:** numbers, byte sizes and day labels follow the active language.

---

## Version 5.0.9

### New Features

- **Custom themes:** derive a full palette from three colors with the Theme Editor board, or through `app.themes`.
- **Persephone and Persephone Light themes:** new installs start on the dark Persephone theme.
- **WebMCP tools:** tools a page registers through `document.modelContext` appear in its agent model.

---

## Version 5.0.8

### New Features

- **Open with:** choose an editor or board for a file from Explorer or Recent Files.
- **HTTPS certificates in Browser:** view a site's certificate from the site-info popover.

### Breaking Changes

- **REST Client is now a bundled board:** scripts must use the board page's `editor.app`; old REST Client tabs and pins are not migrated.

---

## Version 5.0.7

### Breaking Changes

- **Script `ai` global removed:** connect external agents through the MCP server instead.
- **Markdown preview removes active raw HTML** (scripts, iframes, forms and styles).
- **MCP servers refuse browser-based clients** that send an `Origin` header.
- **Release builds ignore `NODE_OPTIONS` and `NODE_EXTRA_CA_CERTS`.**
- **Browser cookies are encrypted:** older versions can no longer read them.
- **Web pages cannot open internal Persephone links or schemes.**

### New Features

- **Screen recording:** record the window, active page or editor area from the header.
- **Agents can cancel native dialogs** through `windows[i].nativeDialog.dismiss()`.

---

## Version 5.0.6

### New Features

- **Windows single sign-on for Microsoft work and school accounts:** opt in under **Settings → Browser Profiles** to use the device's sign-in on supported Microsoft pages.
- **Browser site permissions:** pages ask before using sensitive capabilities; review choices from the URL bar or Settings.
- **F12 opens Persephone's DevTools** when no browser page claims the shortcut.

---

## Version 5.0.5

### New Features

- **Segmented board toolbar control:** boards can show a row of joined choice buttons in the page toolbar.

---

## Version 5.0.4

### Breaking Changes

- **Removed legacy board intent inputs:** `app.boards.openBoard()` accepts only `boardRoot`; use `app.capabilities.invoke()` for capability requests.

### New Features

- **Trusted page automation:** drive browser pages, boards, and the window with trusted mouse and keyboard input.
- **Live content-pipe status:** a status-bar badge shows source loading and errors; boards can add status-bar items.
- **Tor and proxy routing:** `app.fetch` and browser profiles can route through Tor or a SOCKS5/HTTP proxy.
- **Custom content providers and URL schemes** for scripts, and inline Image Viewer pixels for agents.
- **Toast alerts for scripts and agents** through `app.ui.alerts`.
- **Board platform:** supervised module services, content providers with ranged reads, capability handlers, toolbar controls, user settings, clipboard writes, and inspectable manifests.
- **Torrent Viewer** opens and restores torrent sources in one shared list.
- **Excalidraw ships as a bundled board,** and Video Player plays media from archives.
- **Unbounded programmatic `call()` results;** pass `maxLength` to set a limit.

---

## Version 5.0.3

### New Features

- **Structured descriptors:** append `.$describe` to a live model path to get its members and children as data.
- **MCP discovery recovers after lost context:** a `call` with no path returns the overview and resets remembered hints.
- **Special folders open their editors:** `.git` and `.mneme` rows open Git Tree or Mneme directly.
- **Boards can edit folders:** a trusted board can declare `folderEditorMasks` to become the editor for matching folders.
- **Clipboard tool and history:** an opt-in clipboard history page, also readable by agents through `clipboard`.
- **Quick settings in the header:** snip actions and live switches for MCP, Mneme, and the clipboard listener.
- **Drag-and-drop pinning** of editors and boards in **Tools & Editors**.

---

## Version 5.0.2

### Breaking Changes

- **Force Graph is now a board:** install it from the board catalog; without it `.fg.json` opens as raw JSON.

### New Features

- **Workspaces:** project folder tabs are workspaces that agents can see and open.
- **Word Wrap:** a Text Editor toolbar toggle, remembered per page, with a default in Settings.
- **Patch/diff highlighting** for `.patch` and `.diff` files.
- **Board guides:** installed boards ship their own guides, plus new AI Vision authoring and board-review guides.
- **`page-activated` event** tells agents when the active page changes.

---

## Version 5.0.1

### New Features

- **Board and web-page models for agents:** a trusted board or an `ai-vision` web page can publish a model that agents inspect and drive through `call`.
- **Change events for agents:** every `call` result carries unseen events, with `events.recent()` and waiting instead of polling.
- **Guided walkthroughs:** agents can tour Persephone, Settings, boards and web pages one highlighted control at a time.

---

## Version 5.0.0

### Breaking Changes

- **MCP and editor scripting APIs changed:** MCP now exposes a single call tool, editor methods live on page.editor, and editor switching uses page.editorSwitches.
- **Browser interaction setting removed:** connected agents can automate browser pages by default, while user-opened Incognito and Tor pages remain protected.

### New Features

- **Agents can inspect and operate the application:** named page models and a shared call surface expose editor state, controls, services, and actions.
- **Shared screen automation:** agents can inspect and interact with browser pages, boards, and the Persephone window.
- **Agent tools and board inventory:** the tools registry supports discovery and execution, and boards.list() reports installed and trusted boards.
- **In-app User Guide browser:** read guides and release highlights from About or with F1.

---

## Version 4.0.23

### Breaking Changes

- **Removed the React script global:** scripts that reference it must now import or bundle their own dependency.

---

## Version 4.0.22

*Maintenance release: bug fixes and improvements.*

---

## Version 4.0.21

*Maintenance release: bug fixes and improvements.*

---

## Version 4.0.20

*Maintenance release: bug fixes and improvements.*

---

## Version 4.0.19

*Maintenance release: bug fixes and improvements.*

---

## Version 4.0.18

### Breaking Changes

- **Built-in PDF viewer removed:** install the published PDF Viewer board to open local, archived, and web PDFs.
- **Markdown custom-editor priority changed:** boards must use an editorPriority above 10 to take precedence over Markdown Preview.

### New Features

- **Markdown opens in Preview by default:** switch to Text Editor when you need the raw source.
- **Tor connection details:** view the exit IP and location, and reconnect to request a fresh circuit.
- **Board and Grid improvements:** manage board folders from context menus, filter Grid columns by text, and scope board editors to folders.

---

## Version 4.0.17

### Breaking Changes

- **Built-in Todo editor removed:** install the published Todo board for the dedicated task-list interface.

### New Features

- **Boards can store private secrets:** boards get isolated, optionally encrypted environment-variable storage outside their folders.
- **Agents can provision board secrets:** scripts can set up and manage board variables before a board runs.
- **Boards gain app-style interactions:** a default context menu works automatically, and content-host boards can set footer status text.

---

## Version 4.0.16

### New Features

- **Boards can run bundled Node.js scripts:** persephone.executeNode() works without a system Node installation.
- **Boards gain theme chrome tokens:** new background, hover, and selection colors match Persephone's interface.

---

## Version 4.0.15

*Maintenance release: bug fixes and improvements.*

---

## Version 4.0.14

### New Features

- **Boards can act as custom editors:** content-host boards share file handling and live content with built-in editors, and boards can add synchronized sidebar panels.
- **Published board catalog:** discover, install, update, roll back, and uninstall project boards.
- **Tools & Editors hub:** browse editors and boards in a full-page view with catalog search.
- **File and folder shortcuts:** drag Explorer files to Windows Explorer or Teams, open custom folders in tabs, and launch a terminal from folders.

---

## Version 4.0.13

### New Features

- **File Explorer works more like Windows Explorer:** use clipboard cut/copy/paste, real selection, keyboard navigation, and an Add Folder button.
- **MCP can read images and automate Persephone:** agents can receive image pages and explicitly interact with the app window.

---

## Version 4.0.12

### New Features

- **Agent Tools registry:** register reusable scripts as parameterized tools discoverable and runnable over MCP.

---

## Version 4.0.11

### New Features

- **Boards can run in dedicated tabs:** opening a board in its own tab keeps it running while you work elsewhere.
- **Long-running board processes:** boards can keep spawned jobs alive across navigation and reconnect to them later.

---

## Version 4.0.10

*Maintenance release: bug fixes and improvements.*

---

## Version 4.0.9

*Maintenance release: bug fixes and improvements.*

---

## Version 4.0.8

### New Features

- **Screen Snip:** capture a region of the window from the header.
- **Markdown Preview navigation:** follow in-page links with Back history and use an image hover toolbar.
- **Mermaid to Excalidraw:** convert a Mermaid diagram into an editable drawing.

---

## Version 4.0.7

### Breaking Changes

- **Removed .persephone project mode:** the legacy board project mode is no longer supported.

### New Features

- **Boards integrate with Explorer:** browse boards in a switcher, use in-board toolbar actions, and inherit trust where appropriate.

---

## Version 4.0.6

### New Features

- **Boards:** add-on boards provide extensible app tools and editors.
- **Quick folder opening and richer paste:** open folders from Tools & Editors and paste HTML-only images from Office applications.

---

## Version 4.0.5

*Maintenance release: bug fixes and improvements.*

---

## Version 4.0.4

### New Features

- **Mneme knowledge base:** use the built-in knowledge base, which is off by default.
- **Image paste and HTML export:** paste images globally and export HTML Preview images from its toolbar.

---

## Version 4.0.3

### New Features

- **Git integration:** browse repositories with a Git Tree, Branches & Tags, and Changes panels.
- **Git operations and diffs:** commit changes and compare revisions in the Git Diff editor.
- **Image export and browser profiles:** save rendered images as PNG and let MCP recognize browser profiles.

---

## Version 4.0.2

### New Features

- **Folder View navigation:** browse folders with breadcrumb navigation.
- **Editor sidebar panels (through 5.0.17):** Links, Bookmarks, Notebook, Todo, and REST Client gain persistent sidebar views.

---

## Version 4.0.1

### Breaking Changes

- **Persephone 4.0 resets session data on first launch:** the major release also removed IEditorInfo.category from the script API.

### New Features

- **Azure DevOps Mermaid syntax:** Markdown Preview supports Mermaid diagrams using Azure DevOps wiki syntax.

---

## Version 3.0.9

### New Features

- **Cross-editor drag and drop:** move content between editors and drag pinned tabs.

---

## Version 3.0.8

*Maintenance release: bug fixes and improvements.*

---

## Version 3.0.7

### New Features

- **Audio and Links improvements:** Audio Player adds Next Track and Shuffle, while Links gains tag editing and a save button.

---

## Version 3.0.6

*Maintenance release: bug fixes and improvements.*

---

## Version 3.0.5

### New Features

- **Audio Player:** play audio with a spectrum visualizer.

---

## Version 3.0.4

### Breaking Changes

- **Link and scripting APIs changed:** the Link Editor browser selector and three link-event classes were removed.

### New Features

- **Video Player:** play video files in the application.

---

## Version 3.0.3

### New Features

- **Claude scripting and MCP resources:** scripts can use ai.ClaudeSession, and the MCP Inspector supports interactive resource templates.

---

## Version 3.0.2

### New Features

- **Browser automation:** scripts and MCP tools can inspect and control browser tabs, wait for page events, and manage tabs.

---

## Version 3.0.1

### Breaking Changes

- **Script and content APIs updated:** page.sourceLink and io.ZipTreeProvider were removed, archive and editor values were renamed, and tree-item fields changed.

### New Features

- **Browser controls:** add Tor mode, a page menu, and network capture in Show Resources.
- **Expanded script page API:** add page closing, opening links, editor creation, and MCP Inspector navigation.
- **File and archive support:** handle multi-file drops, extract HTML resources, and open more archive formats.

---

## Version 2.0.4

### New Features

- **Archive Editor:** browse files inside supported archives.
- **Page source links:** scripts can inspect a page's sourceLink.

---

## Version 2.0.3

### New Features

- **HTTP and archive content:** open remote and archived content in compatible editors.
- **Folder navigation:** use the File Explorer panel and dedicated Folder View.
- **Script I/O APIs:** use the io namespace and synchronous or asynchronous app events.
- **Open URL dialog:** navigate to a URL with Ctrl+O.

---

## Version 2.0.2

### New Features

- **Background scripts:** app.runAsync() runs work in a background worker.
- **Graph View export:** copy graphs to the clipboard or open them in the Drawing editor.
- **Explorer drag and drop:** move files by dragging them in File Explorer.

---

## Version 2.0.1

### Breaking Changes

- **Rebranded as Persephone:** the app received a new icon and versioned release identity.

---

## Version 1.0.31

*Maintenance release: bug fixes and improvements.*

---

## Version 1.0.30

*Maintenance release: bug fixes and improvements.*

---

## Version 1.0.29

*Maintenance release: bug fixes and improvements.*

---

## Version 1.0.28

### New Features

- **HTTP scripting and REST Client:** scripts can make HTTP requests with app.fetch(), and REST collections have a dedicated editor.

---

## Version 1.0.27

### New Features

- **Browser bookmarks and DRM video:** scripts can react to browser bookmarks, and protected video playback is supported.

---

## Version 1.0.26

### New Features

- **Browser and bookmark controls:** add Tor mode, bookmark menus, rich link tooltips, tab reordering, and page audio indicators.
- **Script automation:** scripts can autoload and report progress.

---

## Version 1.0.25

*Maintenance release: bug fixes and improvements.*

---

## Version 1.0.24

### New Features

- **MCP Inspector and request log:** inspect MCP connections and review requests.
- **Tools & Editors panel:** browse and pin editors, with a script API to open panels.

---

## Version 1.0.23

### New Features

- **Drawing Editor:** create and export Excalidraw drawings, including images captured with Screen Snip.
- **Open in Drawing Editor:** send images, SVGs, and Mermaid diagrams to a new drawing.

---

## Version 1.0.22

### New Features

- **Graph View editing and grouping:** select and group nodes, edit graph data, and control visibility with legends and search.
- **Graph View exports and scripting:** inspect graphs with a script API, export selections to Markdown or Grid, and keep long scripts responsive with await ui().

---

## Version 1.0.21

### New Features

- **Graph View editor:** explore and edit force graphs with node search, properties, links, layout controls, and expandable visibility.

---

## Version 1.0.20

### New Features

- **Archive browsing:** open ZIP and ASAR archives.
- **MCP URL tool:** agents can open URLs with the open_url tool.

---

## Version 1.0.19

### New Features

- **Log View and MCP interactions:** view streamed logs and let agents use dialogs, progress, and formatted outputs.

---

## Version 1.0.18

### New Features

- **Script Library:** import reusable libraries with IntelliSense and a setup wizard.
- **Script Panel controls:** select and save scripts from the panel.

---

## Version 1.0.17

### New Features

- **AI agent integration:** connect through the MCP HTTP server and run TypeScript scripts.
- **Script interactions:** add text dialogs, output suppression, and page.runScript().

---

## Version 1.0.16

### New Features

- **Browser Download Manager:** manage downloads from browser pages.

---

## Version 1.0.15

*Maintenance release: bug fixes and improvements.*

---

## Version 1.0.14

### New Features

- **Browser Bookmarks:** save and manage bookmarks in browser pages.

---

## Version 1.0.13

### New Features

- **Browser and Link editors:** browse the web, organize links, and quickly create link collections.

---

## Version 1.0.12

### New Features

- **Search in Files:** find text across a folder tree with filters and incremental results.

---

## Version 1.0.11

### New Features

- **Todo Editor:** organize tasks in lists with tags, filtering, and search.

---

## Version 1.0.10

### New Features

- **Folder tabs and Markdown search:** open folders in new tabs and find text in Markdown Preview.

---

## Version 1.0.9

### New Features

- **Pinned Tabs:** keep important tabs compact, visible, and preserved across restarts.

---

## Version 1.0.8

### New Features

- **File Explorer, themes, and HTML Preview:** browse files alongside documents, customize the app theme, and preview HTML.
- **Quick Add menu:** create common editor pages from the tab bar.

---

## Version 1.0.7

### New Features

- **Markdown View enhancements:** add syntax-highlighted code blocks, copy actions, and Mermaid diagrams.

---

## Version 1.0.6

### New Features

- **Mermaid editor and Notebook (before its 5.0.18 move to a board):** preview diagrams and organize structured notes.
- **Copy images:** copy images from Image Viewer and SVG Preview to the clipboard.

---

## Version 1.0.5

### New Features

- **About and updates:** view app details and check for new releases.
- **Image and SVG viewers:** preview image files and rendered SVGs.

---

## Version 1.0.4

*Maintenance release: bug fixes and improvements.*

---

## Version 1.0.3

### New Features

- **Grid and file operations:** improvements to JSON/CSV viewing and file handling.

---

## Version 1.0.2

*Maintenance release: bug fixes and improvements.*

---

## Version 1.0.1

### New Features

- **Initial public release:** Monaco editing, JavaScript execution, JSON/CSV grids, Markdown and PDF previews, tab management, and file encryption.

---

## Planned Features

See [GitHub Issues](https://github.com/andriy-viyatyk/persephone/issues) for planned features and known issues.

### Coming Soon

- Web-app test suites with a starter template, reusable page models, and JSON Lines results
- Keyboard shortcut customization
