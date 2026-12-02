/** Bridge contract version exposed to board frames and local manifest compatibility checks. */
// 1.68.0 adds optional tree-folder watch subscriptions through treeProviders.register().
// 1.69.0 adds persephone.browserSession (open/show/hide/close, s.app site-script calls, onClose/onNavigate/onAttention) for declared browserSessions.
export const BOARD_BRIDGE_VERSION = "1.69.0";
