# Key files: board trust

Board trust, permissions and board identity. Checks also run in the renderer registry ([boards-api](boards-api.md)), the frame router
([boards-editor](boards-editor.md)) and main file access ([boards-host](boards-host.md)). Design: [trust](../boards.md#trust). [All areas](../key-files.md).

| Purpose | Files |
|---|---|
| Board trust changes in main: snapshot, subscriptions, `moveTrust` on rename, `recheckBoardAt` before code from a folder starts | `/src/main/board/board-trust-service.ts` |
| Board trust snapshot derivation (trusted and bundled manifests, grants, disabled bundled boards, bundled-wins identity replacement, service and URL-mask claims) | `/src/main/board/board-trust-snapshot-builder.ts` |
| Persisted board trust records (`trustedBoards.json`): grants, the board's identity (`author`, `name`) and migration | `/src/main/board/board-trust-store.ts` |
| Board trust subscriber wiring and consumer order | `/src/main/board/board-trust-subscribers.ts` |
| Board trust permission disclosure copy (human-readable labels for each manifest permission flag) | `/src/renderer/api/boards/board-permission-copy.ts` |
| Board trust request flow: preflights permission and service-use changes, shows the disclosure, writes trust only on acceptance | `/src/renderer/api/boards/request-board-trust.ts` |
| Untrusted-board placeholder (Trust board button) | `/src/renderer/editors/board/UntrustedBoardView.ts` |
| Board manifest permission flags and their normalization (the permission names a check reads) | `/src/shared/board/board-permissions.ts` |
| Board identity (`boardIdentity`, `boardTrustIdentity`, `sameBoardTrustIdentity`) and manifest compatibility | `/src/shared/board/board-stable-identity.ts` |
