# Persephone shell integration. The shell has already loaded the user's profiles; this text then runs through
# -NoExit -Command, so no script file is loaded and the execution policy does not matter. It must stay
# invisible: prompt text, $?, $LASTEXITCODE, $Error, history and key bindings are the user's.
# Constrained language mode does not allow the calls below; the shell then stays plain.
if ($ExecutionContext.SessionState.LanguageMode -eq 'FullLanguage') {
    $global:__persephone = @{
        Prompt = $function:prompt
        ReadLine = $null
        BaseReadLine = $null
        Reading = $false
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
                if ($null -eq $state.BaseReadLine) { $state.BaseReadLine = $state.ReadLine }
                function global:PSConsoleHostReadLine {
                    $success = $?
                    # A later wrapper of the user's may call this one. The inner call then reads with the first line
                    # editor, or the two would call each other for ever.
                    $nested = $global:__persephone.Reading
                    $global:__persephone.Reading = $true
                    try {
                        $read = if ($nested) { $global:__persephone.BaseReadLine } else { $global:__persephone.ReadLine }
                        # PSReadLine reads $? when it starts.
                        if (-not $success) { Write-Error 'status' -ErrorAction Ignore }
                        $line = & $read
                        if (-not $nested) { [Console]::Write("$($global:__persephone.Osc)C$($global:__persephone.Bel)") }
                        $line
                    }
                    finally { $global:__persephone.Reading = $nested }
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
