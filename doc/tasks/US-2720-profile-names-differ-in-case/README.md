# US-2720: A new browser profile named like a deleted one, except for case, does not load pages

**Status:** Recorded bug (2027-01-02), found while US-2718 was completed. The cause is not investigated. Before
implementation this document needs the full investigation and plan required by
[agents-common.md](../../agents-common.md) ("Creating a new task").

## Goal

A profile `work` that is added after the profile `Work` was deleted works at once, and has nothing of the old one.

## How to see it

Seen twice in a UI test, with two versions of the code around the deletion:

1. Add the browser profile `US-2718 Work`, open a page with it and allow notifications. Leave the page open.
2. Delete the profile.
3. Add the profile `us-2718 work` and open a page with it.

The page doesn't load: `navigateAndWait` ends after 20 seconds without a navigation. With exactly the same name it works
(test "a profile with a capital, a space and an accent lists, revokes and deletes its permissions").

## Notes for planning (not verified)

- Both names use one folder and one key of saved permissions (`profileStorageKey` in `src/shared/browser-partition.ts`), but they have two partition
  strings, so Electron has two sessions for one folder. The older one may still hold the files. Then the profile would work after a restart.
- `browserNetworkService` has its queue by partition string, so the new profile doesn't wait until the old one is emptied. Queuing by folder alone
  didn't make the page load.
- Options: one partition string for all names of a folder, or refusing such a name until the next start.

## Acceptance criteria

- The steps above load the page, and notifications are not allowed there.
- Existing profiles with capitals in their names keep their data, sign-ins and permissions.
