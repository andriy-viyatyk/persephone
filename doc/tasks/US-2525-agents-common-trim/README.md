# US-2525: Trim agents-common, add guardrails 13-17

Epic: [EPIC-267](../../epics/EPIC-267.md). Finding: NAV-6 in [11-navigability.md](../../reviews/code-review-2026-12-21/11-navigability.md), and
section 7 of the review. Written by the epic owner, because `doc/agents-common.md` holds the user's rules.

## Goal

Every session reads less, and no rule is dropped, weakened or read in another way. The new UI test rule of the user is written down.

## Removed passages, and where each lives now

| Passage in `doc/agents-common.md` | Now |
|---|---|
| Completing a task: note on where the skills live | `doc/standards/task-completion.md`, word for word |
| Rust implementations | the same page, "Rust implementations", word for word |
| Standalone tasks, steps 1-8, "Steps 2-6 are mandatory", `guides:check` | the same page, word for word. The order of the steps stays in agents-common |
| Epic tasks, deferred review model | the same page, word for word. The meaning of `[ ]` / `[x]` and "review is mandatory before an epic closes" stay |
| Translations at completion, the how | the same page, word for word. The rule itself and the heading stay (skills refer to the heading) |
| "Agents never run the UI suite ... no single test", "Tests may be written, not run ... has not been run" | replaced by the user's new rule of 2026-12-23, see below |
| Folder tree and Key Files table | one table, "Where Things Are": every folder and every file of the two is in it, except the list of sub-folders of `components/` and of `/assets`, and the counts of `boards-assets`, which `folder-structure.md` has |
| "the four `components/` folders ... never receive new pure primitives" | in the table row of `components/`, without the wrong count (there are nine) |
| "the guides corpus is the canonical in-app copy" | in the table row of `/assets` |
| Keeping the index current | last sentence of "Where Things Are" |
| Script Context code sample | duplicate of `doc/architecture/scripting.md` and `assets/guides/scripting/`; a pointer stays |
| Content Delivery Pipeline, details of the three layers, code sample, board link handlers | duplicate of `doc/architecture/content-pipeline.md` (layers, `cleanForStorage`, `SourceSync`, `EditorDraftStore`, `IEditorState.pipe`); a short summary stays |
| Guardrail 11: "each a `DisposableStore`" | dropped: not true any more, both extend `ResourceScope`, which holds the store |

## Added

- Guardrails 13-17 of the review, each with its owner in the code: `LatestRequest`, `document-state.ts`, `PageLeave`; `resolveNewChild`,
  `fs.rename` with `noReplace`, `durable-file.ts`; `JsonFileStore`, `LockedList`, `watched-data-file.ts`, `data-files.ts`; `transferHostInto`,
  `PageTransfer`, `page-move.ts`.
- Guardrail 5: the source has no runtime import cycle, and lint checks it (US-2520). The comment of `npm run lint` names the new checks.
- Guardrail 11: a resource of a service process joins `ModuleServiceProcess.scope` (checked in `src/main/module-service/process.ts`).
- The user's UI test rule: individual new or rewritten tests may run during a task; a full area or the full suite only when the user asks.
- Map rows: key files, how-to-add, boards, task completion, UI test README.

## Acceptance criteria

- Every rule of the old file is in the new file or on a page that the new file calls mandatory.
- Links and anchors resolve (`scripts/docs-check.mjs`).
- No document contradicts the new UI test rule.

Removed map row "Styling / inline-style inventory": US-2522 deletes that page. It counted Emotion and JSX, which the source does not have; its
styling rules are in `doc/standards/coding-style.md`.
