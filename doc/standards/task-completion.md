# Completing a Task or an Epic

This page is mandatory at completion. Start only when the user says "let's complete the task" (or similar): the user tests
manually first and may need more changes.

Canonical `/review`, `/document`, `/userdoc` skill definitions live in [`.agents/skills/`](../../.agents/skills/). Codex
discovers them natively and spawns one sub-agent per skill per [AGENTS.md](../../AGENTS.md); Claude Code runs them as slash
commands via thin wrappers in `.claude/skills/`.

## Standalone tasks (no epic)

1. Verify acceptance criteria
2. Smoke-test the change live in the running Persephone — see
   [Smoke test, not UI tests](../agents-common.md#smoke-test-not-ui-tests)
3. Run `/review` — validate against architecture docs
4. Run `/document` — update developer docs in `/doc/`
5. Run `/userdoc` — update the user-facing guides in `/assets/guides/`
6. Translate new UI text — see [Translations at completion](#translations-at-completion)
7. Update dashboard: mark `[x]`, move to [tasks/completed.md](../tasks/completed.md), remove from dashboard
8. Task folder cleanup (if any): **ask user before deleting**

Steps 2-6 are mandatory unless the user explicitly says to skip.

Work that edits `assets/guides/` also passes `npm run guides:check` (page limit 20,000 characters, hubs
10,000; see [guide-structure.md](guide-structure.md)).

## Epic tasks — deferred review model

`/review`, `/document`, `/userdoc` are scoped to the **epic**, not individual tasks (avoids
re-reviewing the same code).

- **Task within an epic completed:** verify acceptance criteria; keep it `[ ]` on the dashboard;
  do NOT run the skills unless the user asks.
- **User requests review mid-epic** ("review done tasks"): run the three skills over all
  implemented-but-unreviewed tasks, then mark them `[x]`.
- **Completing the epic:** smoke-test the epic's changes live, then run the skills for its
  unreviewed tasks, and mark them `[x]`; translate new UI text (below); move the entire
  epic block to [epics/completed.md](../epics/completed.md) and remove from dashboard; ask before
  deleting task folders.

**Summary:** `[ ]` = implemented but unreviewed; `[x]` = reviewed. Review is mandatory before an
epic closes.

## Rust implementations

For `mneme/`, `launcher/` and `snip-tool/`: skip `/review` (no Rust rules) and `/userdoc` (standalone binaries, not
user-facing UI); verify `cargo build --release` and `cargo test` instead. Run `/document` only if a developer doc needs a
pointer to new top-level structure — the crate's own `README.md` is its primary documentation.

## Translations at completion

If the work added or changed English catalog messages in `src/shared/i18n/en/`, add them to
**every** built-in pack in `assets/languages/` before the task or epic closes, following
[localization.md](localization.md), the [language-pack guide](../../assets/guides/agents/languages.md) and its glossary
(copy the current `hashEnglishMessage()` value into `source`). Done means `npm run i18n:check` reports every pack
complete (`N/N`) with no stale hashes. Work that changed no catalog messages skips this step.
