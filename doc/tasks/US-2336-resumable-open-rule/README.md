# US-2336: One resumable-open rule in `capability-resume/`

**Epic:** [EPIC-237](../../epics/EPIC-237.md) (main-owned capability channel backend) · **Finding:** BRT-8
([03-board-runtime.md](../../reviews/refactoring-2026-12/03-board-runtime.md)) · **Order:** first of three; US-2337
rewrites `terminal-service.ts` afterwards, so this task only re-points imports and calls there.

## Goal

The rule "a channel outlives its frame only for a board page with an owner key calling a method declared `resumable`",
the rule "an abort is a detach only for a resumable channel whose reason is a detached error", and the owner-release
registration are written once, in `src/main/capability-resume/resumable-open.ts`. The board-service backend, the
terminal backend and the channel broker call it. `src/main/terminal-resume.ts` is deleted. No behaviour change.

## Background

Where the rule lives today (found by symbol search):

| Rule | Copy 1 | Copy 2 | Copy 3 |
|------|--------|--------|--------|
| "Is this open resumable" | `BoardServiceBackend.openChannel` in `src/main/board-service-backend.ts`: `const detachable = !!resume && registration.methods[method]?.resumable === true;` | `isResumableOpen` in `src/main/terminal-resume.ts` (a type guard, used in `TerminalService.openChannel`) | — |
| "Is this abort a detach" | `AbortSignal` handler in `openCapabilityChannel` in `src/main/module-service/channel-broker.ts`: `detachable && deliveredDetach && isDetachedError(error)` | `shouldDetach` in `terminal-resume.ts` (`resumable && isDetachedError(reason)`), used in the record's `abort` in `TerminalService.openChannel` | — |
| Owner release registration | `board-service-backend.ts`: `resume.onReleased(`service:${provider.boardRoot}`, () => this.supervisor.releaseOwner(provider.boardRoot, resume.key))` | `registerRelease` in `terminal-resume.ts`: `resume.onReleased("platform-terminal", () => release(resume.key))` | — |

Facts verified in the code:

- `ResumeOwner` (`src/main/capability-resume/ResumeOwner.ts`) is `{ key, onReleased(notifierId, listener) }`;
  `onReleased` is idempotent per `notifierId`. `PageChannelOwners` (same folder) mints it, so a `ResumeOwner` exists
  only for a board page (`board-bridge.ts` `resumeOwner:` returns `undefined` when `"provider" in bound.caller` is
  false). That is the "board page with an owner key" half of the rule; the helper only has to check `resume !== undefined`.
- The board backend passes `ownerKey` to the provider whenever `invocation.resume` exists, but marks the channel
  `detachable` and registers the release only when the method is `resumable`. The terminal backend does the same split
  (`resume` is the resumable owner or `undefined`; `method === "attach"` additionally requires it). The helper must keep
  both: it answers only "is this open resumable", not "is there an owner".
- `isDetachedError` (`src/shared/channel-resume.ts`) is the reason test; `detachedError()` is what the page-frame
  disposal aborts with. Unchanged.
- The broker's check is the same rule as `shouldDetach` (`detachable && isDetachedError(error)`); it additionally
  needs `deliveredDetach` to exist, which is a broker-local lifecycle fact (the relay is already delivered), not part
  of the rule. `relay-ends.ts` `consumerGoneForProvider(detachable)` answers a different question (which frame to
  send the provider when the consumer vanishes: `channel-detached` vs `channel-closed`), so it stays.
- `isResumeAwareCapability(methods)` (`src/shared/capability-contract.ts`, used once, `capability-client.ts`
  `invoke` path: `isResumeAwareCapability(bound.registration.methods) ? this.profile.resumeOwner?.(bound) : undefined`)
  answers "does this capability have any resumable method, so mint an owner key for its calls at all". It is a
  per-capability question in a shared (renderer-reachable) file; the new helper is a per-method question in main.
  It stays as is.
- Docs mentioning `terminal-resume.ts`: `doc/architecture/capabilities.md` (file table), `doc/architecture/folder-structure.md`
  (`capability-resume/` and `terminal-resume.ts` lines in the `src/main` tree), `doc/architecture/key-files.md`
  ("Platform terminal resume routing and owner release" row). `doc/tasks/US-2320-platform-shell-bugs/README.md` mentions
  it in a historical file list; leave it.
- No `window.persephone` surface, wire frame, error code or text changes, so `BOARD_BRIDGE_VERSION` is not bumped.

Owners (guardrail 4):

| Rule | Owner |
|------|-------|
| Resumable open, detach-on-abort, owner-release registration | `src/main/capability-resume/resumable-open.ts` (new) |
| Page owner key and release notification | `src/main/capability-resume/ResumeOwner.ts`, `PageChannelOwners.ts` (unchanged) |
| Detached abort reason | `src/shared/channel-resume.ts` (`isDetachedError`, reused) |
| Notifier id for each backend's release | the backend that registers it (`board-service-backend.ts`, `terminal-service.ts`) |
| Per-capability "needs an owner key" | `src/shared/capability-contract.ts` `isResumeAwareCapability` (unchanged) |

## Implementation plan

- [x] **1. Create `src/main/capability-resume/resumable-open.ts`.**

```ts
import { isDetachedError } from "../../shared/channel-resume";
import type { CapabilityMethod } from "../../shared/capability-contract";
import type { ResumeOwner } from "./ResumeOwner";

/**
 * A channel outlives its frame only for a board page (it has an owner key) opening a method declared `resumable`.
 * Every backend asks this; none re-spells the condition.
 */
export function isResumableOpen(
    resume: ResumeOwner | undefined,
    methods: Readonly<Record<string, CapabilityMethod>>,
    method: string,
): resume is ResumeOwner {
    return resume !== undefined && methods[method]?.resumable === true;
}

/** A page's frame going away detaches a resumable channel; every other abort ends it. */
export function shouldDetach(resumable: boolean, reason: unknown): boolean {
    return resumable && isDetachedError(reason);
}

/**
 * Tells a provider that holds a detached session when the page's lifetime ends, because no channel is left to say it.
 * Idempotent per `notifierId`; each backend supplies its own id (one release notification per backend per page).
 */
export function registerOwnerRelease(resume: ResumeOwner, notifierId: string, release: (ownerKey: string) => void): void {
    resume.onReleased(notifierId, () => release(resume.key));
}
```

  The signatures of `isResumableOpen` and `shouldDetach` are the existing ones (the `methods` parameter is widened to
  `Readonly<...>` only), so call sites keep their shape.

- [x] **2. `src/main/board-service-backend.ts`, `openChannel`.** Add
  `import { isResumableOpen, registerOwnerRelease } from "./capability-resume/resumable-open";`.

  Before:
  ```ts
  const resume = invocation.resume;
  const detachable = !!resume && registration.methods[method]?.resumable === true;
  // A page that vanishes while the provider holds a detached session has no channel left to tell the provider with.
  if (detachable) resume.onReleased(`service:${provider.boardRoot}`, () => this.supervisor.releaseOwner(provider.boardRoot, resume.key));
  ```
  After:
  ```ts
  const resume = invocation.resume;
  const detachable = isResumableOpen(resume, registration.methods, method);
  // A page that vanishes while the provider holds a detached session has no channel left to tell the provider with.
  if (detachable) registerOwnerRelease(resume, `service:${provider.boardRoot}`, (ownerKey) => this.supervisor.releaseOwner(provider.boardRoot, ownerKey));
  ```
  `resume` is a `const`, `detachable` a `const` boolean from a type guard, so TypeScript narrows `resume` inside
  `if (detachable)` (aliased condition), as it did with `!!resume`. If `npm run typecheck` rejects the narrowing, write
  `if (isResumableOpen(resume, ...))` with a local `detachable` assigned in the branch. The rest of the method
  (`...(resume ? { ownerKey: resume.key } : {})`, the trailing `detachable` argument) is untouched.

- [x] **3. `src/main/terminal-service.ts`.** Re-point only; no other edits (US-2337 follows).
  - Replace `import { isResumableOpen, registerRelease, shouldDetach } from "./terminal-resume";` with
    `import { isResumableOpen, registerOwnerRelease, shouldDetach } from "./capability-resume/resumable-open";`.
  - Add the notifier id near the other module-level declarations (after the imports, before `TerminalChannelRecord`):
    ```ts
    /** Notifier id under which the platform terminal registers its owner release (one per page). */
    const RELEASE_NOTIFIER_ID = "platform-terminal";
    ```
  - In `openChannel`, before: `if (resume) registerRelease(resume, (ownerKey) => this.releaseOwner(ownerKey));`
    after: `if (resume) registerOwnerRelease(resume, RELEASE_NOTIFIER_ID, (ownerKey) => this.releaseOwner(ownerKey));`
  - `isResumableOpen(...)` (line `const resume = ...`) and `shouldDetach(record.resumable, invocation.signal.reason)`
    keep their call text. The `if (record.resumable) this.finish(record)` in the `onWebContentsGone` handler is the
    owner-gone path, not the abort rule; leave it for US-2337.

- [x] **4. `src/main/module-service/channel-broker.ts`, `openCapabilityChannel`.** This is the same rule, so use it.
  Add `import { shouldDetach } from "../capability-resume/resumable-open";` and remove the
  `isDetachedError` import if it has no other use in the file (search the file; the only use found is this line).

  Before:
  ```ts
  if (detachable && deliveredDetach && isDetachedError(error)) deliveredDetach();
  ```
  After:
  ```ts
  if (deliveredDetach && shouldDetach(detachable, error)) deliveredDetach();
  ```
  Boolean result is identical (`&&` is commutative here, both operands side-effect free).
  Import direction: `module-service/` importing a sibling main folder `capability-resume/` that only imports `shared/`
  and a type from itself creates no cycle; run `npm run lint` to confirm no import-zone error. If a zone forbids it,
  drop this step and note it in the task (the broker line is then a documented second reader of `isDetachedError`,
  not a second copy of the open rule).

- [x] **5. Delete `src/main/terminal-resume.ts`.** Search for `terminal-resume` in `src/` (only `terminal-service.ts`
  imports it) before deleting.

- [x] **6. Docs (path pointers only; the `/document` step may refine).**
  - `doc/architecture/capabilities.md` (file table row for `terminal-service.ts`): remove the
    `src/main/terminal-resume.ts` link; add `src/main/capability-resume/resumable-open.ts` to the `capability-resume/`
    row (Page owner lifetime ...): "and the one resumable-open / detach / owner-release rule".
  - `doc/architecture/folder-structure.md`: update the `capability-resume/` comment ("Opaque page-owner keys,
    release notifications and the resumable-open rule") and delete the `terminal-resume.ts` line in the `src/main` tree.
  - `doc/architecture/key-files.md` row "Platform terminal resume routing and owner release": replace
    `/src/main/terminal-resume.ts` with `/src/main/capability-resume/resumable-open.ts`.
  - `doc/active-work.md`: link the US-2336 entry to this document:
    `- [ ] [US-2336: One resumable-open rule in \`capability-resume/\`](tasks/US-2336-resumable-open-rule/README.md)`
    (epic task: stays `[ ]` until the epic's review; do not run the completion skills now).
  - `doc/epics/EPIC-237.md` task table: set US-2336 status when implemented.

- [x] **7. Verify.** `npm run typecheck`, `npm run lint`. Search `src/` for `registerRelease`, `terminal-resume`,
  `registration.methods[method]?.resumable` and `isDetachedError(error)` in `channel-broker.ts`: none remain.
  Live check if Persephone is available to the author (optional; behaviour must be identical): open a resumable board
  terminal (`attach` after a page reload still finds the session) and a resumable board-service channel (provider sees
  `channel-detached`, then `owner-released` after closing the page).

## Concerns / decisions

- **Release helper: yes, with the notifier id supplied by the caller.** The two copies differ only in the id and the
  release callback, so one 3-line helper owns "register once per page, call back with the owner key". The ids stay
  with their backends: the board backend's per-provider id `service:${boardRoot}` (one release per provider root) and
  the terminal's constant `"platform-terminal"` (moved into `terminal-service.ts`). Ids must stay unchanged:
  `onReleased` dedupes by id, so renaming would change which registrations collapse.
- **`isResumableOpen` stays a type guard** returning `resume is ResumeOwner`, so the terminal call site
  (`isResumableOpen(...) ? invocation.resume : undefined`) and the board backend need no further change.
- **Broker uses `shouldDetach`:** same boolean rule, so folded in (step 4). `deliveredDetach` existence stays at the call
  site. `consumerGoneForProvider` (`relay-ends.ts`) is not the same rule and is not touched.
- **`isResumeAwareCapability` is out of scope** and stays: it decides per capability whether `capability-client.ts`
  asks for an owner key at all; the new module decides per open. Two different questions, and the shared one cannot
  move into `src/main/`.
- **US-2337 overlap:** this task changes three lines in `terminal-service.ts` (import, a constant, one call). US-2337
  then replaces the channel table around them; keep the constant and helper calls out of that diff by landing this first.
- No unit tests (project policy). Behaviour is covered by the existing terminal and board-service UI tests.

## Acceptance criteria

- `src/main/capability-resume/resumable-open.ts` exports `isResumableOpen`, `shouldDetach`, `registerOwnerRelease`;
  nothing else in `src/` spells `methods[method]?.resumable === true` or `resumable && isDetachedError(...)`.
- `src/main/terminal-resume.ts` no longer exists; `terminal-service.ts` owns `RELEASE_NOTIFIER_ID = "platform-terminal"`.
- `board-service-backend.ts`, `terminal-service.ts` and `channel-broker.ts` import the rule from `capability-resume/`.
- Notifier ids are unchanged (`service:<boardRoot>`, `platform-terminal`); `channel-detached` and `owner-released`
  semantics, terminal attach/replay behaviour, error codes and texts are unchanged; `BOARD_BRIDGE_VERSION` untouched.
- `npm run typecheck` and `npm run lint` pass; the three architecture docs and the dashboard link are updated.

## Files Changed

| File | Change |
|------|--------|
| `src/main/capability-resume/resumable-open.ts` | New: `isResumableOpen`, `shouldDetach`, `registerOwnerRelease` |
| `src/main/board-service-backend.ts` | Use `isResumableOpen` and `registerOwnerRelease` |
| `src/main/terminal-service.ts` | Re-point import, add `RELEASE_NOTIFIER_ID`, call `registerOwnerRelease` |
| `src/main/module-service/channel-broker.ts` | Use `shouldDetach`; drop unused `isDetachedError` import |
| `src/main/terminal-resume.ts` | Deleted |
| `doc/architecture/capabilities.md`, `doc/architecture/folder-structure.md`, `doc/architecture/key-files.md` | Replace `terminal-resume.ts` pointers |
| `doc/active-work.md`, `doc/epics/EPIC-237.md` | Link the task; update status |

## Files that need NO change

- `src/main/capability-resume/ResumeOwner.ts`, `PageChannelOwners.ts` (the owner key and release notifier)
- `src/shared/channel-resume.ts` (`isDetachedError`, `detachedError`)
- `src/shared/capability-contract.ts`, `src/main/capability-client.ts` (`isResumeAwareCapability` stays)
- `src/main/module-service/relay-ends.ts` (`consumerGoneForProvider` is a different question)
- `src/main/module-service-supervisor.ts` (passes `detachable` through; `releaseOwner` unchanged)
- `src/main/board-bridge.ts`, `src/main/board-host/BoardBridgeConnection.ts`, `src/main/capability-router.ts`
  (they produce and carry `ResumeOwner`)
- `src/main/audio-service.ts` (not resumable), `src/terminal-host/*` (host side of the session registry)
- `src/shared/` bridge constants and `BOARD_BRIDGE_VERSION` (no `window.persephone` change)
- `doc/tasks/US-2320-platform-shell-bugs/README.md` (historical file list)
