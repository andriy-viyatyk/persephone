# US-2602: Shell integration leaves the user's shell alone

Epic: [EPIC-280](../../epics/EPIC-280.md). Findings: BRD-B16, BRD-B17 in
[13-bundled-boards.md](../../reviews/code-review-2026-12-24/13-bundled-boards.md).

## Goal

With shell integration the user's prompt, profiles, `$?`, `$LASTEXITCODE`, `$Error`, history, `$PROFILE` and key bindings are as
without it, on Windows PowerShell 5.1, PowerShell 7 and bash, also under a Restricted execution policy.

## Background

- `src/terminal-host/session-launch.ts` (`resolveLaunch`, about lines 83-88) builds the command line. For `pwsh` / `powershell`:
  `-NoLogo -NoProfile -NoExit -File assets/terminal-integration/powershell.ps1`. For bash ids: `--rcfile bash.sh`.
  `integration` is off for an absolute shell path or when `args` are given.
- `session.ts` waits for `ESC ]133;A BEL` (2 s limit) before `opened`; no change there. `shells.ts` only finds the shells: no change.
- The bash script is also copied into the boards of the `persephone-boards` repository (`boards/ssh/scripts/terminal-integration/bash.sh`,
  byte for byte, and `boards/kudu/scripts/terminal-integration/bash.sh` with a header line). They send it to a remote bash. PowerShell
  has no copy.
- Nothing else reads the two scripts.

## Verified findings

All runs used real shells through node-pty (Electron as Node), with a stand-in profile home set only by process environment
(`USERPROFILE`, `APPDATA`, `LOCALAPPDATA`). `$PROFILE` then pointed into the stand-in home (measured), and PSReadLine wrote its history
there. The policy was forced with `PSExecutionPolicyPreference` in the started process only. The user's profile and policy were not
touched. PowerShell 7 was the portable 7.7.1 zip (PSReadLine 2.4.5) in a scratch folder; no installed PowerShell 7 is on this machine.
Windows PowerShell was 5.1.26100 (PSReadLine 2.0.0). Bash was Git Bash 5.3 and WSL Ubuntu bash.

- **BRD-B16 is real, and wider than the review says.** PowerShell: the old script replaces the user's own Enter key handler (the user's
  handler never ran: counter 0 instead of 17), `$LASTEXITCODE` is empty after `cmd /c exit 3`, and the user's prompt always sees `$?` as
  `True`. Bash: the user's `PROMPT_COMMAND` sees `$?` = 0, `$_` = `]` and `PIPESTATUS` = 0. With `set -u` in `.bashrc` the old bash
  script prints `__persephone_first_prompt: unbound variable` and `PS0: unbound variable` at every prompt, and with `set -eu` the shell
  ends at start. A `PROMPT_COMMAND` that sets
  `PS1` removes the `B` marker.
- **BRD-B17 is CONFIRMED** (the review had it PLAUSIBLE): 5.1 under Restricted prints `old.ps1 cannot be loaded because running scripts
  is disabled` and has no markers.
- **The review's fix "`(exit $status)` before the `eval`" is not safe.** A function or subshell that returns a failed status at the
  prompt ends a shell with `set -e` and runs the user's `ERR` trap (measured in Git Bash and WSL). The new script calls the function in
  an `&&` list, which keeps `$?` and does neither.
- **PSReadLine is loaded before the integration text** in 5.1 and 7, also under Restricted (5.1). So the integration does not import
  it, and the user's `Remove-Module PSReadLine` stays in effect.
- **Native commands store a new boxed `$LASTEXITCODE` each time**, also for the same number and for 0 (measured 5.1 and 7). So
  `[object]::ReferenceEquals` tells a new native command from an old value without writing the variable.
- **The host keeps `$?` of the user's command** across the prompt and `PSConsoleHostReadLine` (measured: same `$?` with and without).
- **The `-NoExit` command text lands in the session history** (`Get-History` shows it first, and `r` would run it again). The first prompt
  removes it. It never reaches the PSReadLine history (up arrow).

## Measured cases

Stand-in profile: a custom prompt that records `$?` / `$LASTEXITCODE` / `$Error.Count`, and a custom Enter handler that counts. "Same"
means equal to the run without integration. PS covers 5.1 and 7 under `RemoteSigned`, and 5.1 under `Restricted`.

| Case | Without integration | Old script | New script |
|------|--------------------|------------|-----------|
| `cmd /c exit 3`, then `$?` / `$LASTEXITCODE` | False / 3 | False / empty | same |
| Next line `$?` / `$LASTEXITCODE` | True / 3 | True / empty | same |
| User prompt `$?` after a failed command | False | True | same |
| `$Error.Count` after a failed cmdlet | 1 | 1 | same |
| Custom Enter handler runs | yes | **no** (replaced) | same |
| Markers `D` for `exit 3`, `exit 3`, `exit 0`, failed cmdlet, `exit 7` | none | 3, 3, 0, 1, 7 | 3, 3, 0, 1, 7 |
| `Get-History` at the first prompt | empty | empty | empty |
| `$MyInvocation.HistoryId` of the first command | 1 | 1 | **2** (accepted, see Concerns) |
| `$PROFILE`, loaded profile variables | stand-in, loaded | same path, loaded by dot-source | same, loaded natively |
| Window title | exe path | same | same |
| 5.1 Restricted | profile error, no markers | extra script error, no markers | same output as without, plus markers |
| Profile with `Set-StrictMode -Version Latest`, `$ErrorActionPreference='Stop'`, prompt that runs `cmd` and restores the code | works | not run | same |
| Profile prompt that only uses `Write-Host` | `PS>` added by host | not run | same |
| `Remove-Module PSReadLine; Import-Module PSReadLine` | works | not run | `C` and `D` still work (re-hooked at the next prompt) |
| Constrained language mode (mode set in the same process) | works | not run | nothing is done; `$Error` empty, no markers |
| PS 7 portable, Restricted | publisher question, PSReadLine does not load | same, plus the script error, no markers | same as without, plus markers `A`, `B`, `D`, no `C` |
| Bash: `PROMPT_COMMAND` sees `$?` / `$_` | real | 0 / `]` | same |
| Bash: `PIPESTATUS` in a string `PROMPT_COMMAND` | real | lost | **lost** (see Concerns) |
| Bash: `PIPESTATUS` in an array `PROMPT_COMMAND` (5.1+) | real | lost | same |
| Bash: `set -u` | works | error at each prompt | same |
| Bash: `set -e` with `ERR` trap, `[ 1 = 2 ] && echo x` | shell stays | (not run) | same, trap does not run again |
| Bash: `PROMPT_COMMAND` that sets `PS1` and `PS0` | works | `B` lost | same, `B` and `C` present |

## Implementation plan

Owner of every rule: the two scripts (what the shell does) and `session-launch.ts` (how PowerShell gets the text). No helper from the
epic brief applies.

### 1. `assets/terminal-integration/powershell.ps1` (replace the whole file)

Keep CRLF in the working tree as now (the file is not pinned in `.gitattributes`).

```powershell
# Persephone shell integration. The shell has already loaded the user's profiles; this text then runs through
# -NoExit -Command, so no script file is loaded and the execution policy does not matter. It must stay
# invisible: prompt text, $?, $LASTEXITCODE, $Error, history and key bindings are the user's.
# Constrained language mode does not allow the calls below; the shell then stays plain.
if ($ExecutionContext.SessionState.LanguageMode -eq 'FullLanguage') {
    $global:__persephone = @{
        Prompt = $function:prompt
        ReadLine = $null
        Wrapper = $null
        # The boxed $LASTEXITCODE seen at the last prompt. A native command stores a new object, also for the same number.
        ExitCode = $ExecutionContext.SessionState.PSVariable.GetValue('global:LASTEXITCODE')
        First = $true
        # Windows PowerShell 5.1 has no `e escape.
        Osc = [string][char]27 + ']133;'
        Bel = [string][char]7
    }
    function global:prompt {
        $success = $?
        $state = $global:__persephone
        $exitCode = $ExecutionContext.SessionState.PSVariable.GetValue('global:LASTEXITCODE')
        $status = if ($success) { 0 }
            elseif ($exitCode -and -not [object]::ReferenceEquals($exitCode, $state.ExitCode)) { $exitCode }
            else { 1 }
        # The first prompt emits only A; every later prompt reports the finished command with D first.
        if ($state.First) {
            $state.First = $false
            # The host put this text into the session history; the user never typed it.
            $entry = Get-History -Count 1
            if ($entry -and $entry.CommandLine.Contains('__persephone')) { Clear-History -Id $entry.Id }
        }
        else { [Console]::Write("$($state.Osc)D;$status$($state.Bel)") }
        [Console]::Write("$($state.Osc)A$($state.Bel)")
        # C is written when the line editor returns, so no key binding of the user is replaced.
        if (Test-Path -LiteralPath function:PSConsoleHostReadLine) {
            if (-not [object]::ReferenceEquals($function:PSConsoleHostReadLine, $state.Wrapper)) {
                $state.ReadLine = $function:PSConsoleHostReadLine
                function global:PSConsoleHostReadLine {
                    $success = $?
                    # PSReadLine reads $? when it starts.
                    if (-not $success) { Write-Error 'status' -ErrorAction Ignore }
                    $line = & $global:__persephone.ReadLine
                    [Console]::Write("$($global:__persephone.Osc)C$($global:__persephone.Bel)")
                    $line
                }
                $state.Wrapper = $function:PSConsoleHostReadLine
            }
        }
        # The user's prompt must see $? of the command. Ignore keeps this out of $Error.
        if (-not $success) { Write-Error 'status' -ErrorAction Ignore }
        $output = @(& $state.Prompt)
        $state.ExitCode = $ExecutionContext.SessionState.PSVariable.GetValue('global:LASTEXITCODE')
        # The host shows only the first object of a prompt, and "PS>" for an empty one.
        $text = if ($output.Count) { "$($output[0])" }
        if (-not $text) { $text = 'PS>' }
        # B follows the rendered prompt.
        "$text$($state.Osc)B$($state.Bel)"
    }
}
```

Why each part:
- No `-NoProfile` and no dot-sourcing: the host loads the four profiles itself, so their variables, functions and messages are native.
- No `Import-Module PSReadLine` and no `Set-PSReadLineKeyHandler`: `C` comes from wrapping `PSConsoleHostReadLine`, the function the host
  calls for each line. It covers every accept key and keeps a custom handler. The wrapper is checked at each prompt, so a later re-import
  of PSReadLine (a new function object) is wrapped again.
- `$?` is made false again with `Write-Error -ErrorAction Ignore` (not added to `$Error`) directly before the user's prompt and before
  PSReadLine reads it. starship uses the same technique.
- `$LASTEXITCODE` is only read, never written. `PSVariable.GetValue` works under `Set-StrictMode`, also when the variable does not exist.
- Only the first object of the user's prompt is used, because the host does the same.

### 2. `src/terminal-host/session-launch.ts`

Add beside `validateOpen`:

```ts
/** PowerShell gets the script as readable text, so no script file is loaded and the execution policy does not apply.
 *  Not `-EncodedCommand`: security tools warn about it. The text is about 3500 characters; a command line holds 32767. */
async function powershellIntegrationArgs(directory: string): Promise<string[]> {
    const script = await fs.readFile(path.join(directory, "powershell.ps1"), "utf8");
    return ["-NoExit", "-Command", script.replace(/^\uFEFF/, "")];
}
```

In `resolveLaunch`, change `const integration` to `let integration`, and replace

```ts
if (integration && (entry.id === "pwsh" || entry.id === "powershell")) args = ["-NoLogo", "-NoProfile", "-NoExit", "-File", path.join(integrationDirectory, "powershell.ps1")];
```

with

```ts
if (integration && (entry.id === "pwsh" || entry.id === "powershell")) {
    // entry.args is ["-NoLogo"]; the shell loads the user's profiles itself.
    try { args = [...entry.args, ...await powershellIntegrationArgs(integrationDirectory)]; }
    catch { integration = false; } // A missing script leaves a plain shell, not a failed open.
}
```

`ShellLaunch.integration` and its comment stay. Callers of `resolveLaunch` (only `session.ts` `run`) need no change.

### 3. `assets/terminal-integration/bash.sh` (replace the whole file, LF, as pinned by `*.sh text eol=lf`)

```bash
# Loaded as the interactive bash rcfile; keep the user's normal setup and prompt.
if [ "${PERSEPHONE_SHELL_LOGIN-}" = "1" ]; then
    if [ -r /etc/profile ]; then
        source /etc/profile
    fi
    for __persephone_profile in "$HOME/.bash_profile" "$HOME/.bash_login" "$HOME/.profile"; do
        if [ -r "$__persephone_profile" ]; then
            source "$__persephone_profile"
            break
        fi
    done
    unset PERSEPHONE_SHELL_LOGIN __persephone_profile
elif [ -r "$HOME/.bashrc" ]; then
    source "$HOME/.bashrc"
fi
__persephone_first_prompt=1
# Runs before the user's PROMPT_COMMAND. It returns the status it found, and the caller passes "$_" as the only
# argument, so the user's commands see the same $? and $_ as without it. The initial prompt emits only A;
# every later prompt reports the finished command with D first. The call is made in an && list, so a failed
# command does not run the user's ERR trap again and does not end a shell with `set -e`.
__persephone_prompt() {
    local status=$?
    if [ -n "${__persephone_first_prompt-}" ]; then unset __persephone_first_prompt
    else printf '\033]133;D;%s\007' "$status"; fi
    printf '\033]133;A\007'
    return "$status"
}
# Runs after the user's PROMPT_COMMAND, which may have set PS1 or PS0 anew. Prompt strings decode \e and \a
# themselves; \[ \] keep the marker out of the prompt width.
__persephone_marks() {
    case ${PS1-} in
        *'133;B'*) ;;
        *) PS1="${PS1-}"'\[\e]133;B\a\]' ;;
    esac
    if [ "${BASH_VERSINFO[0]}" -gt 4 ] || { [ "${BASH_VERSINFO[0]}" -eq 4 ] && [ "${BASH_VERSINFO[1]}" -ge 4 ]; }; then
        case ${PS0-} in
            *'133;C'*) ;;
            *) PS0="${PS0-}"'\e]133;C\a' ;;
        esac
    fi
}
# Bash 5.1+ runs every element of an array PROMPT_COMMAND; each element then sees $? of the command by itself.
# Older versions run only the first element, so they take the string branch.
if { [ "${BASH_VERSINFO[0]}" -gt 5 ] || { [ "${BASH_VERSINFO[0]}" -eq 5 ] && [ "${BASH_VERSINFO[1]}" -ge 1 ]; }; } \
    && [[ "$(declare -p PROMPT_COMMAND 2>/dev/null)" == "declare -a"* ]]; then
    PROMPT_COMMAND=('__persephone_prompt "$_" && : "$_"' "${PROMPT_COMMAND[@]}" __persephone_marks)
else
    PROMPT_COMMAND='__persephone_prompt "$_" && : "$_"'$'\n'"${PROMPT_COMMAND:+${PROMPT_COMMAND}$'\n'}"__persephone_marks
fi
```

The bash launch line in `session-launch.ts` does not change. The script has no single quote problem for the boards: they escape the text.

### 4. Documents

- `assets/guides/boards/services-and-capabilities.md`, the paragraph about shell integration (around line 147): after the marker text add:
  "The local PowerShell loads its profiles as usual and gets the integration as text, so it also works under a restricted execution policy.
  The user's prompt, key bindings, `$?`, `$LASTEXITCODE`, `$Error` and history stay as without it. In a constrained language mode the shell
  is plain and `shellIntegration` is false." Keep the bash sentence and `PERSEPHONE_SHELL_LOGIN`.
- `doc/architecture/key-files/`: no new file and no changed owner, no change. No message keys, no `BOARD_BRIDGE_VERSION` change (the
  `window.persephone` surface is unchanged).
- Release note (userdoc step): "The terminal no longer changes your PowerShell or bash prompt, exit codes, Enter key and history; Windows
  PowerShell no longer fails under the default execution policy."

### 5. Follow-up outside this task

`persephone-boards`: copy the new `bash.sh` into `boards/ssh/scripts/terminal-integration/` (byte for byte, as its `CLAUDE.md` requires) and
into `boards/kudu/scripts/terminal-integration/` (keep its header line), then version and publish both boards. A remote bash 3.x takes the
string branch.

## UI tests

New file `integration-test/tests/capabilities/terminal/terminal-shell-integration.test.mjs`. It reuses the fixture board
`capabilities-terminal/drain-board`. The open and close steps (`withTerminal`, `subscribe`) are in
`integration-test/tests/helpers/terminal-board.mjs`, shared with `terminal-output.test.mjs` (rule 9).

Common steps:
1. Make a home in `ctx.fixture("us-2602/<case>")`: `Documents/WindowsPowerShell/profile.ps1`, `AppData/Roaming`, `AppData/Local`
   (`node:fs/promises`, recursive). The `Documents` folder must exist, or `$PROFILE` is empty.
2. Open with `shell: "powershell"`, `cols: 200`, no `shellIntegration` key, and
   `env: { USERPROFILE: home, APPDATA: home + "/AppData/Roaming", LOCALAPPDATA: home + "/AppData/Local", PSExecutionPolicyPreference: <case> }`.
3. Helper `stream()` = all `output` data joined. Helper `typeLine(text)` counts `ESC ]133;B BEL` in the stream, sends
   `{ type: "input", data: text + "\r" }`, and waits (20 s) until the count grew.
4. Before the shell starts, a `-NoProfile` PowerShell with the same environment checks that the profile paths and the PSReadLine
   history path are inside the fixture home, so no real profile is loaded. The first line is `"PF<$PROFILE>"`, as a second check.
5. Match result lines with a pattern that needs a value, for example `/R<(True|False)\|/`, because the typed line is echoed with `$?`.

Profile text:

```powershell
$global:EnterCount = 0
function global:prompt { $q = $?; "P[$q]> " }
Set-PSReadLineKeyHandler -Key Enter -ScriptBlock { $global:EnterCount++; [Microsoft.PowerShell.PSConsoleReadLine]::AcceptLine() }
```

Tests (`requires: ["launch", "windows"]`):

1. `PowerShell integration keeps the user's prompt, exit code, Enter key and history` (`RemoteSigned`). Type `"H<$(@(Get-History).Count)>"`,
   `cmd /c exit 3`, `"R<$?|$LASTEXITCODE|$($Error.Count)>"`, `Get-Item C:\nope-us2602`, `cmd /c exit 3`, `cmd /c exit 3`, `cmd /c exit 0`,
   `"E<$($global:EnterCount -gt 0)>"`. Expect `opened.shellIntegration`; `H<1>` (the `PF` line only, not the integration text); `R<False|3|0>`; `P[False]` after `cmd /c exit 3`; `E<True>`; the `D` values in order
   contain `3`, `1`, `3`, `3`, `0`. Unfixed code fails: `R<False||0>`, the prompt shows `P[True]`, `E<False>`. The history assert guards the
   removal of the integration text (the old code passes it).
2. `PowerShell integration works under a Restricted policy` (`Restricted`; the profile is not loaded, so do not assert its prompt).
   Type `"PF<$PROFILE>"`, `cmd /c exit 3`, `"R<$?|$LASTEXITCODE>"`. Expect `opened.shellIntegration` true, `D;3`, `R<False|3>`, and no
   `.ps1 cannot be loaded` text that names `powershell.ps1`. Unfixed code fails: no markers, the script error is in the stream.
3. `Bash integration lets the user's PROMPT_COMMAND see the status` (`requires: ["launch", "windows", "git"]`, run with `--with git`; bash has
   no integration entry on Windows, so the test starts Git Bash itself: `shell: "C:/Program Files/Git/bin/bash.exe"`,
   `args: ["--rcfile", <repo>/assets/terminal-integration/bash.sh]` with forward slashes, `env: { HOME: home }`). The home has
   `.bashrc`:

   ```bash
   set -u -e
   trap 'echo "TRAP<$?>"' ERR
   PROMPT_COMMAND='_s=$?; echo "UPC<$_s>"; PS1="$ "'
   ```

   Type `[ 1 = 2 ] && echo x`, then `echo "ALIVE<$?>"`. Expect `UPC<1>` and `ALIVE<1>` after the first command, no `TRAP<`, no `unbound variable`, and `B` markers. Unfixed code fails at start: the old script prints `PS0: unbound variable` and the shell ends before the first prompt (measured), so the
   input wait must have a time limit.
   Note: `[ 1 = 2 ] && echo x` does not end a `set -e` shell by itself; do not type a plain `false`.

No test for constrained language mode (no safe way to start it from a test), for PowerShell 7 (not installed on the test machine; the script
is the same) and for `PSReadLine` re-import (manual check above). No unit test.

## Concerns / Open questions

1. **Decided: `-NoExit -Command <text>`, not `-EncodedCommand`.** Some security products on company PCs warn about an encoded command, and a readable command line hides
   nothing. Both forms behaved identically in 5.1 and 7 (measured; node-pty quotes the multi-line text correctly). The epic design is changed to match.
2. **History id.** `$MyInvocation.HistoryId` of the first command is 2, because the host numbers the removed entry. A prompt that shows the
   history number sees it. PowerShell has no public way to reset the number.
3. **The command line is longer.** `Get-Process` / Task Manager show the script text (about 3500 characters) for the shell process. The window
   title is unchanged.
4. **`PIPESTATUS` in a string `PROMPT_COMMAND`** shows one value (ours). `$?` and `$_` are right. Turning the string into an array would fix it
   but changes the type of the user's variable, so it is not done.
5. **Prompts replaced after start** (for example a Python `Activate.ps1` wraps `prompt` and writes before calling it) can make the `D` status
   0 for a failed command, and `. $PROFILE` that redefines `prompt` removes the markers. Both are as before.
6. An empty Enter after a failed command reports `D;1` (bash reports the old status). Same as before; the terminal board reads `D` only for
   a command it sent.
7. Under Restricted, a portable PowerShell 7 asks to trust the publisher and does not load PSReadLine, with and without Persephone. An installed
   PowerShell 7 was not tested under Restricted.

## Acceptance criteria

- [ ] In a new Windows PowerShell and PowerShell 7 terminal, the user's prompt, `$?`, `$LASTEXITCODE`, `$Error`, Enter key binding and history
  behave as in a shell started without integration (the table above).
- [ ] Under `PSExecutionPolicyPreference=Restricted` a Windows PowerShell terminal shows no error from Persephone and has `A`, `B`, `C`, `D`.
- [ ] `D` carries a native command's own code, else 0 or 1; an old `$LASTEXITCODE` is not reported for a later failed cmdlet.
- [ ] Bash: a string and an array `PROMPT_COMMAND` see the command's `$?`; `set -e`, `set -u` and an `ERR` trap behave as without it.
- [ ] `npm run typecheck`, `npm run lint`, the three new tests, and a short live check in the dev Persephone pass.

## Progress

- [x] powershell.ps1
- [x] session-launch.ts
- [x] bash.sh
- [x] guide text
- [x] tests (written; all three fail on the unfixed code)

## Final text in Windows PowerShell 5.1 (2026-12-24)

`resolveLaunch` and `spawnPty` were bundled and run through node-pty with a fixture home, under `RemoteSigned` and `Restricted`
(`-NoLogo -NoExit -Command <3320 characters>`). Markers `A`, `B`, `C`, `D` arrive; `D` is 3 for `cmd /c exit 3`, 1 for a failed
cmdlet, 0 otherwise; `$?` / `$LASTEXITCODE` are False / 3; typed double quotes and backslashes arrive unchanged; no parser error.
Under `Restricted` the only error is the native one for `profile.ps1`, the same as without integration (`$Error.Count` 1 in both).
The UI tests on the fixed code and the live check in the dev Persephone are not run yet (the epic owner runs the tests).

## UI test results on the unfixed code (2026-12-24, dev target, one test per run)

| Test | Result | Failed with |
|------|--------|-------------|
| PowerShell integration keeps the user's prompt, exit code, Enter key and history | Failed, as expected | `R<False\|\|0>` (want `R<False\|3\|0>`), `P[True]` (want `P[False]`), `E<False>` (want `E<True>`). `H<1>`, `shellIntegration` and the `D` list `0,0,3,0,1,3,3,0,0` already pass: guards. |
| PowerShell integration works under a Restricted policy | Failed, as expected | `powershell.ps1 cannot be loaded` is in the output and `shellIntegration` is false. The later asserts were not reached. |
| Bash integration lets the user's PROMPT_COMMAND see the status (`--with git`) | Failed, as expected | `unbound variable` and no prompt marker: the shell ends at start. The later asserts (`UPC<1>`, `ALIVE<1>`, no `TRAP<`, `C` marker) were not reached; the measured table above covers them. |

No test was skipped. `terminal-output.test.mjs` "a session whose consumer never reads ends" passes with the shared helper.

## Files changed

| File | Change |
|------|--------|
| `assets/terminal-integration/powershell.ps1` | New text (step 1) |
| `assets/terminal-integration/bash.sh` | New text (step 3) |
| `src/terminal-host/session-launch.ts` | PowerShell gets `-NoExit -Command` (step 2) |
| `assets/guides/boards/services-and-capabilities.md` | Shell integration paragraph |
| `integration-test/tests/capabilities/terminal/terminal-shell-integration.test.mjs` | New tests |
| `integration-test/tests/helpers/terminal-board.mjs` | New, shared open and close steps |
| `integration-test/tests/capabilities/terminal/terminal-output.test.mjs` | Uses the shared helper |

No change needed: `src/terminal-host/shells.ts`, `session.ts`, `screen-mirror.ts`, `terminal-messages.ts`, `src/main/terminal/*`,
`assets/boards/terminal/*`.
