# Key files: capabilities

The capability bus: contract, registry, routing, clients and permission checks. Design: [capabilities](../capabilities.md). [All areas](../key-files.md).

| Purpose | Files |
|---|---|
| Unified capability architecture (registry, router, clients, agent surface and legacy projections) | `/doc/architecture/capabilities.md` |
| Board capability and fetch APIs: `persephone.intent.*`, capability clients, fetch streams, typed errors | `/src/board-shim/capability-api.ts`, `/src/board-shim/fetch-api.ts` |
| Shared capability IPC request, outcome and board intent types | `/src/ipc/capability-bus-channels.ts` |
| Capability backend interface and board-service/audio adapters | `/src/main/capability/capability-backend.ts`, `/src/main/board/board-service-backend.ts`, `/src/main/media/audio-backend.ts` |
| Per-owner main capability invocation client (request validation, duplicate ids, cancellation, lifetime and errors) | `/src/main/capability/capability-client.ts` |
| Main capability router (resolution, authorization and method dispatch) and the guard around one call (limits, deadline, watches) | `/src/main/capability/capability-invocation.ts` |
| Main capability registry (platform and eligible board provider index) | `/src/main/capability/capability-registry.ts` |
| Platform terminal resume routing and owner release | `/src/main/capability-resume/resumable-open.ts`, `/src/main/capability-resume/PageChannelOwners.ts` |
| Main capability authorization, resolution and routing | `/src/main/capability/capability-router.ts` |
| Board capability frame adapter (intent dispatch, capability list/invoke, outcome shaping and error conversion) | `/src/renderer/api/capabilities/board-capability-frame-adapter.ts` |
| Board open-intent dispatch: page look-up per request, per-page FIFO, frame readiness, cancellation, one settle path | `/src/renderer/api/capabilities/BoardCapabilityDispatcher.ts` |
| Lazy built-in capability open-handler table | `/src/renderer/api/capabilities/builtin-open-handlers.ts` |
| App capabilities script client and legacy result projection | `/src/renderer/api/capabilities/CapabilitiesClient.ts` |
| Renderer capability index mirror | `/src/renderer/api/capabilities/capability-index.ts` |
| Typed renderer capability-open handler and platform payload validators | `/src/renderer/api/capabilities/open-dispatch-server.ts`, `/src/renderer/api/capabilities/platform-payload-validators.ts` |
| Shared renderer capability error type and normalization | `/src/renderer/api/capability-error.ts` |
| Missing image/diagram capability feedback (user-facing no-handler messages) | `/src/renderer/api/capability-feedback.ts` |
| Capability API types (`ICapabilities`) | `/src/renderer/api/types/capabilities.d.ts` |
| Watch contract, file details and action policy (`isWatchable`, `watchTreeFolder`, `treeActionPolicy`: which clipboard, drop, delete, create a tree allows) | `/src/renderer/content/tree-providers/tree-provider-capabilities.ts` |
| Agent capability discovery and method nodes | `/src/renderer/scripting/ai-vision/namespaces/capabilities.ts` |
| Named capability proxy builder | `/src/shared/capability-client.ts` |
| Capability declarations, normalization and shared contract | `/src/shared/capability-contract.ts` |
| Capability deadlines, payload and concurrency limits | `/src/shared/capability-limits.ts` |
| Platform capability provider metadata | `/src/shared/platform-capabilities.ts` |
