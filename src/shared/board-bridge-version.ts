/** Bridge contract version exposed to board frames and local manifest compatibility checks. */
// 1.68.0 adds optional tree-folder watch subscriptions through treeProviders.register().
// 1.69.0 adds persephone.browserSession (open/show/hide/close, s.app site-script calls, onClose/onNavigate/onAttention) for declared browserSessions.
// 1.70.0 adds manifest linkHandlers: a trusted board claims URL schemes and receives links as capability intents; window.persephone is unchanged.
// 1.71.0 adds persephone.setPageTitle() for a board's own plain-board page.
export const BOARD_BRIDGE_VERSION = "1.71.0";
