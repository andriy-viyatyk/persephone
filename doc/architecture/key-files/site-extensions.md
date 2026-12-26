# Key files: site extensions

Site extensions: store, trust, injection, fetch broker and agent actions. [All areas](../key-files.md).

| Purpose | Files |
|---|---|
| Site-extension fetch broker: cookieless HTTPS on the page's own session, grant checks, redirect, timeout and size limits | `/src/main/site-extensions/site-extension-fetch-service.ts` |
| Site-extension request enforcement (validated immutable host matcher snapshot and one synchronous webRequest listener per persistent browser session) | `/src/main/site-extensions/site-extension-request-service.ts` |
| Site-extension trust grants in main: bound to folder, injection and fetch hosts and request rules; atomic writes, window broadcasts | `/src/main/site-extensions/site-extension-trust-service.ts` |
| Site-extension management helpers (extension-folder containment check, confirmation, directory removal, and trust revocation) | `/src/renderer/api/site-extensions/site-extension-management.ts` |
| Site-extension request-rule publisher (startup readiness, serialized renderer snapshot pushes, and settings/trust refresh triggers) | `/src/renderer/api/site-extensions/site-extension-request-rules.ts` |
| Site-extension trust mirror (renderer snapshot, injection/fetch host-set and ordered request-rule comparison, folder binding, enable/revoke/trust operations) | `/src/renderer/api/site-extensions/site-extension-trust.ts` |
| Site-extension agent API (`app.siteExtensions`: list/create/reload/remove; scaffold never grants trust) | `/src/renderer/api/site-extensions/site-extensions-agent.ts` |
| Site-extension store: manifest validation, host index, configured root, script reads, request-rule snapshot and listing summary | `/src/renderer/api/site-extensions/site-extensions.ts` |
| Site-action result validation and dispatch (closed result union and opens in existing editors) | `/src/renderer/editors/browser/site-extensions/site-extension-actions.ts` |
| Site-action contract validation (bounded action trees, identifiers, labels and icons shared across the main-world runtime and renderer) | `/src/shared/site-extension-actions.ts` |
| Site-extension request-rule grammar, canonical ordered comparison, and bounded matcher compiler shared by manifest, trust, IPC, and main request enforcement | `/src/shared/site-extension-request-rules.ts` |
| Page-visible site runtime names and ref marker (spelled once) and every host-to-runtime call expression | `/src/shared/site-runtime-contract.ts`, `/src/renderer/editors/browser/site-extensions/site-runtime-calls.ts` |
| Site-extension page-model helpers and temporary element-ref registry | `/src/site-extension-helpers.ts` |
| Standalone site-extension runtime (main-world `expose()`, `setActions()`, `fetchText()` and `onDispose()` API bundled for browser-page injection) | `/src/site-extension-runtime.ts` |
