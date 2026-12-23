# EPIC-250: Lock in the refactoring guardrails

## Status

**Status:** Completed (2026-12-11)
**Created:** 2026-12-11

## Overview

Roadmap item **Phase 6** of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md) (§4), the last
epic of that roadmap. The review's §6 proposed guardrails 8–12 for the drift forms it found (named rules spelled
inline, plumbing copied per service, member facts inferred from path strings, undeclared lifetimes, platform branches
in feature code). EPIC-234 to EPIC-249 built the owners and checks those guardrails point at. This epic writes the
guardrails into the shared agent context, the delegated planning brief and the review checklist, and confirms the two
lint checks that enforce them are wired into `npm run lint`.

## Goals

- `doc/agents-common.md` lists guardrails 8–12 in the style of 1–7, each pointing at the module or check that
  enforces it; the section stays short (it loads into every session).
- The delegated planning brief (`.claude/skills/persephone-codex-dev/SKILL.md`, step 1 and the step 2 review list) and
  the `/review` checklist (`.agents/skills/review/SKILL.md`) check guardrails 8–12.
- The platform ESLint rule (EPIC-246, US-2389) and the describe-table check (EPIC-234, US-2328) run in `npm run lint`;
  any gap found is closed or recorded.
- §4 of the roadmap marks Phase 6 Done, and a "Roadmap complete" note lists the epics and the open follow-ups.

## Design

- Doc, skill and check-script edits only: no runtime code, no `window.persephone` change (no bridge bump), no catalog
  messages, no guide changes.
- `AGENTS.md` lists no guardrails (it points at `doc/agents-common.md`), so it needs no edit. `doc/standards/coding-style.md`
  keeps the full platform rule text; guardrail 12 links to it and it links back.
- Done by Opus directly (small doc edits; the orchestrator allowed it). No task folders.

## Linked Tasks

| Task | Title | Status |
|------|-------|--------|
| US-2407 | Guardrails 8–12 in agents-common, the planning brief and the review checklist | Done |
| US-2408 | Guardrail checks in `npm run lint`: confirm both, extend the describe check's namespace pairs | Done |
| US-2409 | Describe check: cover `settings`, `capabilities`, `tools`, `events` and `clipboard` | Planned (follow-up) |

## Notes

### 2026-12-11
- **US-2407.** Guardrails 8–12 added to `doc/agents-common.md` with their owners: 8 names example owner functions
  (`treeActionPolicy`, `hrefKey` / `treeItemKey`, `boardGitCatalog.owningSourceKey`, `pageOwnerOf`,
  `featureUnavailableReason`); 9 the shared modules the epics extracted; 10 `src/shared/ai-vision-call-policy.ts`, the
  browser tier on each row and `scripts/describe-tables-check.mjs`; 11 `BoardConnectionScope` / `BoardOwnerScope`
  (`DisposableStore`), `BrowserEditor.tabReleased` and `PageRemoteTabState`; 12 `selectPlatformBackend`, the feature
  table and the `platform-check/no-scattered-platform-checks` rule with its shrink-only `platformChecks` allowlist.
  Guardrail 3 now names both god-file lists (2026-11 §2.3, 2026-12 §3.8). The planning brief's guardrail paragraph and
  its review list cover 8–12. The `/review` checklist gained rule 12 (guardrails 1–12); while there, its rules 6 and 7
  (the removed React `useContentViewModel` hook and Emotion styled components) were replaced with the current
  `VanillaView` and CSS rules from agents-common, and rule 11 (`!`) now names the strict-folder exception (guardrail 7).
- **US-2408.** Both checks confirmed: `npm run lint` is `eslint . && node scripts/describe-tables-check.mjs`; the
  platform rule is `error` for `src/**/*.ts(x)`, a throwaway `isLinux` / `process.platform` file failed it, and no
  `eslint-disable` for it exists in `src/`. Gap found and closed: the describe check compared only 7 namespace
  descriptors with their `.d.ts` interfaces. Twelve more pairs now run (19 in total); `IDownloads.init` (internal
  bootstrap) and `IUserInterface.guide` (agent-only node) are allow-listed, and a namespace pair now honours the
  allow-list for interface members the way facade classes already did. A probe member added to `IThemes` failed the
  check. The five namespaces it cannot read yet are US-2409.
- **Completion:** `/review` (Sonnet) found no concerns and confirmed every symbol the guardrails name; its two
  line-wrap suggestions were applied. `/document` and `/userdoc` (Sonnet): nothing to update. `npm run build-prod`
  passed.
- **Decision (user's place):** the review checklist's stale React/Emotion rules were fixed rather than recorded,
  because a reviewer following them would report false findings against the guardrails this epic adds.
