# What the Tests Are For

Decided by the user (2027-01-02). It applies to every plan, review and release:

- **Tests are an instrument to find bugs, not a goal.** A green report is worth nothing by itself.
- **One full run is enough.** After it, fix what it found and run only the tests that failed. When they pass, the release is fine in
  general. Never repeat the full suite to see everything green at once, and don't propose it because code changed since: the fixes
  themselves are such a change.
- **A full run before a release is useful, not mandatory.** It takes hours; the user decides whether there is one.
- **Fixing every bug is not a goal either.** Every application has bugs. One that is found later, or that isn't worth its time now, is
  recorded and fixed in another version.

How the suite works: [integration-tests.md](integration-tests.md). The release step: step 0 of [release-process.md](release-process.md).
