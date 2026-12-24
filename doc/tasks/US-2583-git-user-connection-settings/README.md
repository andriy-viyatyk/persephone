# US-2583: Git runs with the user's connection programs and a fixed output format

Epic: [EPIC-277](../../epics/EPIC-277.md). Findings: MAIN2-B4, MAIN2-B5 and the Git probe item of
[01-main-services.md](../../reviews/code-review-2026-12-24/01-main-services.md). **Security relevant.**

## Goal

Working-copy Git uses the user's SSH and password program, and its output does not depend on the user's display settings. No repository and no
board gets a new way to run a program.

## Background

- `childEnvironment` (`src/main/git/git-binary.ts`) drops every `GIT_*` variable and the names that simple-git guards. It exists because
  simple-git 4 throws when a **supplied** environment holds a guarded name, and Persephone must supply one (`.env(name, value)` on an empty
  instance would drop `PATH` and `HOME`). The connection variables were dropped with the rest (EPIC-225), not by a separate decision.
- simple-git 4.0.2 / argv-parser 2.0.1 have two guards:
  - `allowEnvironment`: a supplied variable that starts with `GIT_` or is in the parser's env list throws unless its name is listed.
  - `unsafe.*`: the env list and the arguments are checked by category. `GIT_SSH` and `GIT_SSH_COMMAND` need `allowUnsafeSshCommand`;
    `GIT_ASKPASS` and `SSH_ASKPASS` need `allowUnsafeAskPass`; `GIT_SSH_VARIANT` needs only `allowEnvironment`.
- A permission also allows the matching config key in the arguments (`-c core.sshCommand=`, `-c core.askPass=`, `--config-env`).
- **That is not reachable.** Working-copy arguments come only from the renderer's Git API (`src/ipc/contracts/git.ts`,
  `src/ipc/main/git-handlers.ts`). Boards have no working-copy Git call and `app` has no `git` member. In `working-copy-*.ts` every `args[0]`
  is a literal or a fixed `-c` with a fixed key; caller text (branch, ref, remote, path, message) comes after the command name, where Git does
  not read `-c` as configuration (`clone` is not used). Catalog Git gets neither variables nor permissions.
- **No board can change the main process environment.** Board code runs in other processes; `execute` merges `env` into a copy for the child
  (`command-runner.ts`). The main process writes `process.env` only in `windows-env.ts` (fixed Windows folder names) and test mode. A board
  that may run programs can change the user's stored environment, but it can then already run anything.
- Version probes and catalog Git use `childEnvironment` unchanged.

### What Git does with each variable

| Variable | Use | Precedence | Why keeping it adds nothing for a repository or a board |
|---|---|---|---|
| `GIT_SSH_COMMAND` | Shell line that replaces `ssh` | Over `core.sshCommand`, over `GIT_SSH` | The repository's `core.sshCommand` runs today; the variable only takes that away |
| `GIT_SSH` | One program, no shell, instead of `ssh` | **Under** `core.sshCommand` | Replaces only the default `ssh`, which already runs |
| `GIT_SSH_VARIANT` | Says which options the program takes | Over `ssh.variant` | Names no program |
| `GIT_ASKPASS` | Program that answers user name and password prompts | Over `core.askPass`, over `SSH_ASKPASS` | Takes influence from the repository; an empty value switches askpass off |
| `SSH_ASKPASS` | The same for Git's last choice; also used by `ssh` | **Under** `core.askPass` | The repository's `core.askPass` runs today |

Sources: git documentation, [environment variables](https://git-scm.com/docs/git#Documentation/git.txt-codeGITSSHcode),
[`core.sshCommand`](https://git-scm.com/docs/git-config#Documentation/git-config.txt-coresshCommand), and
[gitcredentials](https://git-scm.com/docs/gitcredentials#_requesting_credentials). `credential.helper` entries are asked **before** any
askpass program; this is unchanged. `GIT_TERMINAL_PROMPT=0` stops only Git's own terminal prompt, not an askpass program or `ssh`.

**Correction to the epic:** it says Git prefers these variables to `core.sshCommand` and `core.askPass`. That is not so for `GIT_SSH` and
`SSH_ASKPASS` (measured with Git 2.55 on Windows: the repository's `core.sshCommand` won over `GIT_SSH`, its `core.askPass` over
`SSH_ASKPASS`). The conclusion stays: neither variable gives a repository anything.

### Relative programs (measured, throwaway repositories, Git 2.55 for Windows)

- A value with a folder part that is not absolute **runs a file of the repository**: `GIT_SSH`, `GIT_SSH_COMMAND` and `GIT_ASKPASS` all did.
- A bare name is looked up in `PATH` only, not in the current folder, directly and through the shell. A `PATH` with `.` or an empty entry
  would search it, as it already does for `ssh` itself; this task does not change `PATH`.
- `GIT_SSH_COMMAND` goes through `sh` when it has spaces or backslashes; unquoted backslashes are eaten there.
- A missing program is printed by Git or `sh` with its **full value** (`error: cannot spawn <path>`,
  `<whole line>: line 1: <path>: No such file or directory`, `unable to read askpass response from '<path>'`).

### Which user settings break a parser (measured)

| Setting | Effect | Fixed by |
|---|---|---|
| `log.showSignature=true` | `No signature` or gpg text before the hash and before the commit message. It can also start a `gpg.program` that the repository names | `-c log.showSignature=false` |
| `log.showRoot=false` | `log --follow` leaves out the first commit of a file's history | `-c log.showRoot=true` |
| `i18n.logOutputEncoding=ISO-8859-1` | Non-ASCII subjects, names and messages are read as broken UTF-8 | `-c i18n.logOutputEncoding=UTF-8` |

No effect on a parser: `color.ui`, `color.status`, `color.diff`, `log.decorate`, `log.follow`, `log.mailmap`, `log.date`, `log.abbrevCommit`,
`core.quotePath`, `core.abbrev`, `core.pager`, `column.ui`, `branch.sort`, `format.pretty`, `status.relativePaths`, `status.short`,
`status.branch`, `status.showUntrackedFiles`, `diff.noprefix`, `diff.mnemonicPrefix`, `diff.relative`, `diff.submodule`, `diff.wordDiff`.
`status.renames=false` and `diff.renames=false` show a staged rename as delete and add: a valid user choice, not changed.

## Implementation plan

- [x] Write the tests below and run them on the unfixed code.
- [x] New `src/main/git/connection-environment.ts`, the one owner of the list and both rules:

```ts
const CONNECTION_VARIABLES = ["GIT_SSH", "GIT_SSH_COMMAND", "GIT_SSH_VARIANT", "GIT_ASKPASS", "SSH_ASKPASS"] as const;

/** What working-copy Git keeps from Persephone's environment, and what simple-git must be told. */
export function connectionEnvironment(source = process.env): {
    variables: NodeJS.ProcessEnv;        // original key spelling
    allowEnvironment: string[];          // names of the kept keys only
    unsafe: { allowUnsafeSshCommand?: true; allowUnsafeAskPass?: true }; // only for a kept program variable
};
/** Replaces values of the connection variables in Git's output by "$NAME". */
export function redactConnectionValues(text: string): string;
```

  - A key matches by `key.toUpperCase()` on Windows and exactly on Linux (use `isWindows` from `shared/platform`).
  - One named rule, `runsNoRepositoryFile(name, value)`; a variable that fails it is dropped and
    `console.warn` names the **variable only** ("... what it starts could depend on the current folder").
    - Empty value, or `GIT_SSH_VARIANT`: keep.
    - `GIT_SSH`, `GIT_ASKPASS`, `SSH_ASKPASS`: a bare name (no `/ \ :`) or a fully qualified path.
    - `GIT_SSH_COMMAND` (shell line): reject when it holds one of ``; & | < > ( ) ` $`` or a line break. Split into words: space and tab
      separate, `'` and `"` group and are removed, a backslash before a space or tab joins. Then:
      1. the first word is a bare name without `=`, or an accepted path;
      2. every word with `/` or `\` (for `key=value`, the value) is an accepted path;
      3. the value of `-F` and `-I` (next word, or attached) is an accepted path or `none`, also without a separator: `ssh` reads a
         configuration or loads a library from it.
    - Accepted path: fully qualified; in the shell line also `/...` (the root of Git's shell) and `~/...`.
  - "Fully qualified": export `isFullyQualifiedWindowsPath` from `src/shared/windows-executable-lookup.ts` (the existing `FULLY_QUALIFIED`
    pattern) and use it there too; on Linux `path.posix.isAbsolute`. So `C:ssh.exe`, `\tools\ssh.exe` and `tools\ssh.exe` are dropped.
  - `redactConnectionValues`: take the five values from `process.env`; candidates are the whole value and each of its words, only those that
    hold whitespace or a separator and have at least 4 characters. Longest first; `/` and `\` match each other; ignore case on Windows.
    A bare program name is left: it is not private, and replacing `ssh` would damage every SSH message.
- [x] `git-binary.ts`, `createGit`, only when `!catalog` (system and bundled alike): call `connectionEnvironment()`, push its
  `allowEnvironment`, merge its `unsafe`, and `Object.assign(environment, connection.variables)` after the environment is built.
  `childEnvironment`, `bundledEnvironment` and the probes do not change.
- [x] `git-runner.ts`, `runWorkingCopy`: one constant, used for every command; `commandName(args)` keeps reading the caller's `args`.

```ts
/** The user's display settings that would change what the parsers read. */
const FIXED_OUTPUT = ["-c", "log.showSignature=false", "-c", "log.showRoot=true", "-c", "i18n.logOutputEncoding=UTF-8"];
// before: git.raw(args)          after: git.raw([...FIXED_OUTPUT, ...args])
// before: new GitFailure(output || (result ? silent : errMessage(error)), exitCode)
// after:  new GitFailure(redactConnectionValues(output || (result ? silent : errMessage(error))), exitCode)
```

- [x] `working-copy-log.ts`, `parseLog`: `if (!isGitObjectId(hash)) throw new Error("Git returned a malformed log.");`
  (`src/shared/git-object-id.ts`). The existing `catch` in `log` puts it in `error`.
- [x] `git-binary.ts`, probe cache: a `probe-failed` result is forgotten after `const PROBE_RETRY_MS = 30_000`. `getSystemDetection` and
  `getBundledDetection` share one helper that starts an unref'd timer and clears its own variable only if it still holds the same promise
  (a preference change may have replaced it). Callers in between still get the cached failure.
- [x] Docs: a row for `connection-environment.ts` in `doc/architecture/key-files/git.md`; one sentence each in
  `doc/architecture/secondary-views.md` ("Working-copy Git (main)") and in "Errors and limits" of `assets/guides/editors/git-tree.md`
  (the five variables are used; a relative path in them is not; Persephone reads them at its start).

No new message, no bridge change, no script type change.

## Tests

New module `integration-test/tests/tools/git/git-user-settings.test.mjs`, helpers from `./helpers.mjs`. No real remote, no real `ssh`
credential use, no global configuration of the user.

- A "recorder" is a `#!/bin/sh` script written with mode `0o755`: it creates one marker file and prints `x`; the SSH ones then `exit 1`.
- The test host starts the app with its own `process.env`. So: save and delete the five variables, set them in the `whileStopped` callback of
  `ctx.restartApp`, delete them again after it returns; in `finally` restore and restart once more.
- Fetch as a user: click the caret `[data-name="git-tree-pull"] button >> nth=1`, then `menus[0].click ["fetch-all"]`.
- SSH repositories: remote `ssh://example.invalid/repo.git`. HTTP repositories: a `node:http` server in the test on `127.0.0.1` (port 0) that
  answers 401 with `WWW-Authenticate: Basic`; repository config `credential.helper=""` (the system config may start a credential window) and
  `http.proxy=""`.

1. **"Git history reads a signed commit whatever the log settings say"** (`requires: ["git"]`). Commits "commit initial", "café" and a signed
   one made with `git hash-object -t commit -w` (a `gpgsig` header with a dummy `BEGIN SSH SIGNATURE` block; no key, no gpg). Repository
   config: `log.showSignature=true`, `log.showRoot=false`, `i18n.logOutputEncoding=ISO-8859-1`. Open the Git Tree. Assert: the row "café" is
   shown; the Diff tab of the signed commit lists its file; in the file's `file-diff` page the history picker lists "commit initial".
   Fails now: the hash starts with "No signature" so the file list is empty, the subject is broken, and the first commit is missing.
2. **"Fetch uses GIT_SSH and SSH_ASKPASS from the environment"** (`requires: ["git", "launch"]`). Launch with both set to absolute recorders.
   SSH repository without `core.sshCommand`: fetch, the `GIT_SSH` marker appears. Then set `core.sshCommand` to a second recorder: fetch,
   only that one runs. HTTP repository: fetch, the `SSH_ASKPASS` marker appears.
   Fails now: both variables are dropped, no marker (plain `ssh` fails on the `.invalid` name; no askpass runs).
3. **"Fetch uses GIT_SSH_COMMAND and GIT_ASKPASS over the repository settings"** (`requires: ["git", "launch"]`). Launch with both set
   (on Windows spell one `Git_Ssh_Command`, which proves the case rule) and `GIT_DIR` set to a folder that does not exist. Repositories set
   `core.sshCommand` and `core.askPass` to "repository" recorders. Assert: only the environment markers appear; the Git Tree still reads the
   repository (`GIT_DIR` stays dropped). Fails now: the repository markers appear.
4. **"A relative connection program is not used"** (`requires: ["git", "launch"]`). Launch with `GIT_SSH_COMMAND=tools/ssh`,
   `GIT_ASKPASS=tools/ask`; the repositories hold recorders at those paths, and fallback recorders in `core.sshCommand` / `core.askPass`.
   Assert: fallback markers appear, markers of `tools/` do not. Passes now (all is dropped); it fails on a fix that keeps every value.
5. **"A failed connection program is not quoted in the error"** (`requires: ["git", "launch"]`). Launch with `GIT_SSH` = an absolute path of a
   missing file below a folder `private-us2583`. Fetch; the toast contains `$GIT_SSH` and not `private-us2583`.
   Fails now: the variable is dropped, so the toast has no `$GIT_SSH`.

Not reached by a test: the failed-probe retry (a `git.exe` that fails once and then works cannot be made from a script on Windows; check by
reading); bundled Git (same `createGit` path; check once live with the Git preference set to bundled); Linux (run the module in the VM if
the user asks).

## Deviations

The rules of the plan are applied as written. These checks only drop more values, or move a line without changing behaviour.

- **Words as the shell reads them.** The rules must hold twice: for the words as written and for the words after POSIX quoting (an unquoted
  backslash is removed; in double quotes `\\` is one backslash). So an unquoted `C:\tools\ssh.exe` or a double-quoted UNC path is dropped; the
  shell would not run that file anyway.
- **A quoted or attached `~` does not expand.** `"~/ssh"` as the program ran `./~/ssh` of the repository (measured). The program word and the
  value of `-F` / `-I` accept `~/` only unquoted at the start of a word. Other words accept it, because `ssh` expands `~` itself.
- **Grouped ssh options.** `ssh -vF cfg` loaded the repository's `cfg` and ran its `ProxyCommand` (measured). `-F` / `-I` are also found behind
  `ssh` options that take no argument. A trailing `-F` without a value is refused.
- **Shell patterns.** `*`, `?` and `[` are refused like the operators: the shell can expand them to a file of the repository.
- The value of an attached `-F` / `-I` is checked by that rule only, not also as a word with a separator.
- `environmentNamesAreCaseInsensitive` and `pathsNeedDrive` are new named facts in `src/shared/platform.ts`: the lint rule refuses
  `isWindows` in the new module.
- Fetch in the tests clicks the menu row `[data-name="git-tree-pull-menu"] [data-name="fetch-all"]`; `menus[0]` does not list a split button's
  menu.
- The warning for a dropped variable is printed once per variable.

## Value table of `runsNoRepositoryFile`

Run with a throwaway script outside the repository, on Windows. 120 rows, no difference from the expectation. `GIT_ASKPASS` and
`SSH_ASKPASS` gave the same result as `GIT_SSH` in every row. The last rows of `GIT_SSH_COMMAND` show the accepted limit of concern 1.

| Variable | Value | Result |
|---|---|---|
| GIT_SSH, GIT_ASKPASS, SSH_ASKPASS | (empty) | used |
| GIT_SSH, GIT_ASKPASS, SSH_ASKPASS | `plink.exe` | used |
| GIT_SSH, GIT_ASKPASS, SSH_ASKPASS | `ssh` | used |
| GIT_SSH, GIT_ASKPASS, SSH_ASKPASS | `C:\tools\ssh.exe` | used |
| GIT_SSH, GIT_ASKPASS, SSH_ASKPASS | `C:/Program Files/x/plink.exe` | used |
| GIT_SSH, GIT_ASKPASS, SSH_ASKPASS | `\\server\share\x.exe` | used |
| GIT_SSH, GIT_ASKPASS, SSH_ASKPASS | `C:ssh.exe` | dropped |
| GIT_SSH, GIT_ASKPASS, SSH_ASKPASS | `\tools\x` | dropped |
| GIT_SSH, GIT_ASKPASS, SSH_ASKPASS | `tools\x` | dropped |
| GIT_SSH, GIT_ASKPASS, SSH_ASKPASS | `tools/x` | dropped |
| GIT_SSH, GIT_ASKPASS, SSH_ASKPASS | `./x` | dropped |
| GIT_SSH, GIT_ASKPASS, SSH_ASKPASS | `/usr/bin/ssh` | dropped |
| GIT_SSH, GIT_ASKPASS, SSH_ASKPASS | `~/x` | dropped |
| GIT_SSH_VARIANT | `putty` | used |
| GIT_SSH_VARIANT | `tools/x` | used |
| GIT_SSH_VARIANT | (empty) | used |
| GIT_SSH_COMMAND | (empty) | used |
| GIT_SSH_COMMAND | `ssh` | used |
| GIT_SSH_COMMAND | `plink.exe -batch` | used |
| GIT_SSH_COMMAND | `"C:/Program Files/x/plink.exe" -batch` | used |
| GIT_SSH_COMMAND | `'C:\Program Files\x\plink.exe' -batch` | used |
| GIT_SSH_COMMAND | `"C:\Program Files\x\plink.exe"` | used |
| GIT_SSH_COMMAND | `C:/tools/ssh.exe -v` | used |
| GIT_SSH_COMMAND | `/usr/bin/ssh` | used |
| GIT_SSH_COMMAND | `~/bin/ssh` | used |
| GIT_SSH_COMMAND | `ssh -i ~/.ssh/key` | used |
| GIT_SSH_COMMAND | `ssh -i "~/.ssh/key"` | used |
| GIT_SSH_COMMAND | `ssh -i C:/Users/x/.ssh/key` | used |
| GIT_SSH_COMMAND | `ssh -i key` | used |
| GIT_SSH_COMMAND | `ssh -F ~/.ssh/config` | used |
| GIT_SSH_COMMAND | `ssh -F /etc/ssh/ssh_config` | used |
| GIT_SSH_COMMAND | `ssh -FC:/x/cfg` | used |
| GIT_SSH_COMMAND | `ssh -F none` | used |
| GIT_SSH_COMMAND | `ssh -Fnone` | used |
| GIT_SSH_COMMAND | `ssh -o ProxyCommand=C:/x/nc.exe` | used |
| GIT_SSH_COMMAND | `ssh -o "ProxyCommand=C:/x/nc.exe %h %p"` | used |
| GIT_SSH_COMMAND | `ssh -oUserKnownHostsFile=~/.ssh/kh` | used |
| GIT_SSH_COMMAND | `plink -i C:\\keys\\k.ppk` | used |
| GIT_SSH_COMMAND | `C:\ Files/ssh` | dropped |
| GIT_SSH_COMMAND | `C:ssh.exe` | dropped |
| GIT_SSH_COMMAND | `\tools\x` | dropped |
| GIT_SSH_COMMAND | `"\tools\x"` | dropped |
| GIT_SSH_COMMAND | `tools\x` | dropped |
| GIT_SSH_COMMAND | `tools/ssh` | dropped |
| GIT_SSH_COMMAND | `./ssh` | dropped |
| GIT_SSH_COMMAND | `\\server\share\x.exe` | dropped |
| GIT_SSH_COMMAND | `'\\server\share\x.exe'` | used |
| GIT_SSH_COMMAND | `"\\server\share\x.exe"` | dropped |
| GIT_SSH_COMMAND | `//server/share/x.exe` | used |
| GIT_SSH_COMMAND | `C:\tools\ssh.exe` | dropped |
| GIT_SSH_COMMAND | `C:\tools/ssh` | dropped |
| GIT_SSH_COMMAND | `"~/ssh"` | dropped |
| GIT_SSH_COMMAND | `'~/ssh'` | dropped |
| GIT_SSH_COMMAND | `~"/ssh"` | dropped |
| GIT_SSH_COMMAND | `ssh -F cfg` | dropped |
| GIT_SSH_COMMAND | `ssh -Fcfg` | dropped |
| GIT_SSH_COMMAND | `ssh -vF cfg` | dropped |
| GIT_SSH_COMMAND | `ssh -4Fcfg` | dropped |
| GIT_SSH_COMMAND | `ssh -F` | dropped |
| GIT_SSH_COMMAND | `ssh -F "~/cfg"` | dropped |
| GIT_SSH_COMMAND | `ssh -F~/cfg` | dropped |
| GIT_SSH_COMMAND | `ssh -F ./cfg` | dropped |
| GIT_SSH_COMMAND | `ssh -I lib.dll` | dropped |
| GIT_SSH_COMMAND | `ssh -Ilib.dll` | dropped |
| GIT_SSH_COMMAND | `ssh -TI lib.dll` | dropped |
| GIT_SSH_COMMAND | `ssh -o ProxyCommand=tools/x` | dropped |
| GIT_SSH_COMMAND | `ssh -oProxyCommand=./x` | dropped |
| GIT_SSH_COMMAND | `ssh -o "ProxyCommand=sh tools/x"` | dropped |
| GIT_SSH_COMMAND | `ssh -o "ProxyCommand tools/x"` | dropped |
| GIT_SSH_COMMAND | `ssh -i ./key` | dropped |
| GIT_SSH_COMMAND | `sh tools/x` | dropped |
| GIT_SSH_COMMAND | `X=1 ssh` | dropped |
| GIT_SSH_COMMAND | `ssh; x` | dropped |
| GIT_SSH_COMMAND | `ssh && x` | dropped |
| GIT_SSH_COMMAND | `ssh \| x` | dropped |
| GIT_SSH_COMMAND | `ssh > x` | dropped |
| GIT_SSH_COMMAND | `ssh $X` | dropped |
| GIT_SSH_COMMAND | `$HOME/ssh` | dropped |
| GIT_SSH_COMMAND | `'x'` | dropped |
| GIT_SSH_COMMAND | `ssh\nx` | dropped |
| GIT_SSH_COMMAND | `"ssh` | dropped |
| GIT_SSH_COMMAND | (spaces) | dropped |
| GIT_SSH_COMMAND | `. ./x` | dropped |
| GIT_SSH_COMMAND | `ssh*` | dropped |
| GIT_SSH_COMMAND | `s?h` | dropped |
| GIT_SSH_COMMAND | `[s]sh` | dropped |
| GIT_SSH_COMMAND | `ssh -F C:/x/cfg*` | dropped |
| GIT_SSH_COMMAND | `ssh -i *` | dropped |
| GIT_SSH_COMMAND | `ssh -o ProxyCommand=C:/x/nc?` | dropped |
| GIT_SSH_COMMAND | `"C:/x/ssh[1].exe"` | dropped |
| GIT_SSH_COMMAND | `ssh '*'` | dropped |
| GIT_SSH_COMMAND | `-?` | dropped |
| GIT_SSH_COMMAND | `sh wrapper` | used |
| GIT_SSH_COMMAND | `ssh -o PKCS11Provider=lib.dll` | used |

## Test results

`integration-test/tests/tools/git/git-user-settings.test.mjs`, dev target, Windows, one test per run, 0 skipped.

| Test | Unfixed code | Fixed code |
|---|---|---|
| Git history reads a signed commit whatever the log settings say | Failed: the row "café" is not shown | Passed |
| Fetch uses GIT_SSH and SSH_ASKPASS from the environment | Failed: no marker | Passed |
| Fetch uses GIT_SSH_COMMAND and GIT_ASKPASS over the repository settings | Failed: no environment marker | Passed |
| A relative connection program is not used | Passed, as expected | Passed |
| A failed connection program is not quoted in the error | Failed: the toast has no `$GIT_SSH` | Passed |

Two earlier runs of the two fetch tests failed only in the runner's cleanup: its short call right after the last app restart timed out on
the loaded machine. The test now waits until the restarted window answers. One run in which other tasks wrote `src/main` files at the same
time also lost the app (no readiness, popup cleanup timeouts).

Live check with bundled Git (`git.binary` = `bundled`, test instance started with `GIT_SSH` = a recorder): fetch ran the recorder.

Not run: pull and push with these variables (same `createGit` and `runWorkingCopy` path as fetch), `GIT_SSH_VARIANT`, the failed-probe retry,
Linux.

## Concerns

1. **Arguments that name a file without a separator stay.** `ssh` reads most of them as data (`-i key`, `-S socket`), and `-F` and `-I`, which
   lead to a program, are covered. Not all of them are data: an interpreter runs such a file (`sh wrapper.sh` runs `wrapper.sh` of the current
   folder), and `-o PKCS11Provider=lib.dll` names a library. This is accepted: such a value would work in no other folder, a terminal does the
   same with it, and the name comes from the user's own environment, not from the repository or a board. A line with a variable or a pipe (`$HOME/...`) is not used, as today.
2. **Hooks and helpers** of a working copy now inherit the variables and the three `-c` settings, as from a terminal that sets them. Hooks are
   not cloned and already run as the user.
3. **The program receives host and path from the repository's remote URL**, as `ssh` does today. Git refuses a host that starts with `-`.
4. **Redaction covers what Persephone shows.** `DEBUG=simple-git`, set by the user, prints the whole child environment, as it does today.
5. **`safe.directory` is not planned here (not small).** `detectRepo` returns `null` for every failure. The Git Tree opened on such a
   repository already shows Git's text in its red line (from the code). A file page only offers no Git. Showing the reason there needs a new
   result shape for `gitDetectRepo`, a change of the renderer's cache, a place in the UI, a new message in 17 packs, and a test-only way to
   force the refusal (`GIT_TEST_ASSUME_DIFFERENT_OWNER` is filtered). Keep it as a separate backlog item.
6. **The renderer still caches "no repository"** per folder; a folder detected during a failed probe stays so until restart or a preference
   change. Same missing error channel as 5.
7. **Bare program names are not redacted** (see the plan). This is the one limit of the "no value in errors" rule.

## Acceptance criteria

- [ ] Fetch, pull and push use each of the five variables, with system and bundled Git. (Fetch verified; see "Test results".)
- [x] A relative path in them runs nothing from a repository; catalog Git and the probes keep the full filter.
- [x] `unsafe.allowUnsafeSshCommand` / `allowUnsafeAskPass` are set only when such a variable is kept.
- [x] No value with a path or arguments appears in a toast or log.
- [x] History, commit messages and file history are right with the three settings above.
- [x] A failed Git probe is tried again after 30 seconds.
- [x] `npm run typecheck`, `npm run lint` and the new tests pass.

## Files changed

| File | Change |
|---|---|
| `src/main/git/connection-environment.ts` | New: the list, the relative-program rule, redaction |
| `src/main/git/git-binary.ts` | Working-copy Git gets the variables; probe retry |
| `src/main/git/git-runner.ts` | `FIXED_OUTPUT`; redacted `GitFailure` |
| `src/main/git/working-copy-log.ts` | `parseLog` refuses a bad hash |
| `src/shared/windows-executable-lookup.ts` | Export `isFullyQualifiedWindowsPath` |
| `src/shared/platform.ts` | `environmentNamesAreCaseInsensitive`, `pathsNeedDrive` |
| `integration-test/tests/tools/git/git-user-settings.test.mjs` | New tests |
| `doc/architecture/key-files/git.md`, `doc/architecture/secondary-views.md`, `assets/guides/editors/git-tree.md` | Docs |

## Files that need no change

`working-copy-status.ts`, `working-copy-mutations.ts`, `working-copy-discard-guard.ts`, `git-push.ts`, `git-temp-index.ts`,
`src/ipc/**`, `src/renderer/**`, `src/main/test-mode/**`, board catalog code.
