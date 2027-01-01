/** Bridge contract version exposed to board frames and local manifest compatibility checks. */
// 1.68.0 adds optional tree-folder watch subscriptions through treeProviders.register().
// 1.69.0 adds persephone.browserSession (open/show/hide/close, s.app site-script calls, onClose/onNavigate/onAttention) for declared browserSessions.
// 1.70.0 adds manifest linkHandlers: a trusted board claims URL schemes and receives links as capability intents; window.persephone is unchanged.
// 1.71.0 adds persephone.setPageTitle() for a board's own plain-board page.
// 1.72.0 adds resumable capability channels: the manifest method flag `resumable`, `ownerKey` in service capability handlers and
// channel info, the `channel-detached` close reason and `persephone.service.onOwnerReleased()`; it also adds terminal@1 resume to the
// platform provider (the sessions() call, the resumable attach() channel, opened.sessionId/resumed and the no-session/busy error codes);
// window.persephone is unchanged.
// 1.73.0 adds persephone.openTerminal({ cwd, argv?, shell? }) for boards granted execute or service.
// 1.74.0 makes browser init scripts (addInitScript, removeInitScript, clearInitScripts) and the page clock (clock.install, clock.fastForward, clock.uninstall) test powers of persephone.call(); window.persephone is unchanged.
// 1.75.0 makes locator selection one rule: hover and click with { nth } now reveal and hold :hover on the nth match (was silently dropped); reads count all matches, as documented; window.persephone is unchanged.
// 1.76.0 makes persephone.call() script.execute and page-script runs agent-origin everywhere: a user-opened Incognito or Tor browser page, and window.screen while one is visible, now refuse them as they already refused the call tree; window.persephone is unchanged.
// 1.77.0 adds the csvHeaderRow option to persephone.openContent(): a "grid-csv" page takes its column names from the first row.
// 1.78.0 adds optional full-quality 48 kHz stereo capture to audio@1; window.persephone is unchanged.
// 1.79.0 makes pages opened out of an Incognito or Tor page session only; persephone.call() refuses the user's ones with private-page; window.persephone is unchanged.
// 1.80.0 makes persephone.content.open() follow the board's network permission and the page's session for HTTP(S), and its file access for Mneme documents; window.persephone is unchanged.
// 1.81.0 adds persephone.host.onFlush(callback): before the host saves, reloads, switches, closes or moves a content board's document, it asks the board for text that still waits.
// 1.82.0 adds the expected option to persephone.writeFile(): the file is replaced atomically only while it still holds that text (null: while it does not exist), else it fails with code conflict.
// 1.83.0 keeps what the user typed or chose in a toolbar control when the board updates it without naming value; a set() or an update()
// that names value wins and drops a waiting input message; window.persephone is unchanged.
// 1.84.0 makes a capability request (and so a link) reach only a tab that shows the board now: a request still waiting when the tab
// changes goes to another tab of the board or a new one, a running one ends with handler-closed; a waiting request can arrive with the startup
// message (persephone.intent.get()); discardPage keeps a page that has further requests waiting; window.persephone is unchanged.
// 1.85.0 refuses a path or file: URL that names another computer with permission-denied, without contacting it, unless the board may use it;
// window.persephone is unchanged.
// 1.86.0 makes persephone.getFilePath() and getSourceUrl() answer the current file after Save As or a rename, and ends a watch of the
// hosted document when the document moves to another path; window.persephone is unchanged.
// 1.87.0 makes a host.setContent() of one view of a content board reach the other views, makes host.onFlush() work in sidebar views, and
// combines a write built on an older text with the newer one by lines; window.persephone is unchanged.
// 1.88.0 makes persephone.content.open() read the schemes of the board's own
// content provider, and checks the proxy of persephone.fetch() against the board's network and appScripting permissions; window.persephone is
// unchanged.
// 1.89.0 keeps what a board says while it loads (status text, tab mute button, working state); a value that cannot be copied fails its
// own call only; openRawLink() takes any data:image/ URL with editor "image-view"; password fields offer no Cut or Copy in the built-in
// menu; window.persephone is unchanged.
// 1.90.0 makes an audio@1 capture that cannot open say why (no-handler for a missing device, handler-closed for another failure,
// permission-denied only for a refusal) and closes a raw capture whose microphone is lost; a content provider's watch is subscribed again
// after its service restarts and the open document is read again; a board whose manifest becomes unreadable loses its watches and browser
// sessions; a board behind a junction uses only the files and folders remembered on its own record; window.persephone is unchanged.
// 1.91.0 accepts disabled on a window.persephone.toolbar select option: the option is shown and cannot be chosen.
// 1.92.0 keeps the messages of a service or capability channel that the other side closed before the first onMessage(): that listener
// gets them (they were dropped); window.persephone is unchanged.
// 1.93.0 adds the manifest field ownPanels: a board that draws its own panels gets no frame around its page, and --p-page-padding;
// window.persephone is unchanged.
export const BOARD_BRIDGE_VERSION = "1.93.0";
