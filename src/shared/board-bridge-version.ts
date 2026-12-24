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
export const BOARD_BRIDGE_VERSION = "1.82.0";
