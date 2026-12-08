$global:__persephonePreviousPrompt = $function:prompt
foreach ($profilePath in @($PROFILE.AllUsersAllHosts, $PROFILE.AllUsersCurrentHost, $PROFILE.CurrentUserAllHosts, $PROFILE.CurrentUserCurrentHost)) {
    if ($profilePath -and (Test-Path -LiteralPath $profilePath)) { . $profilePath }
}
$global:__persephonePreviousPrompt = $function:prompt
# Windows PowerShell 5.1 has no `e escape; build ESC and BEL from char codes so both editions emit real markers.
$global:__persephoneOsc = [string][char]27 + "]133;"
$global:__persephoneBel = [string][char]7
$global:__persephoneFirstPrompt = $true
function global:prompt {
    $success = $?
    $nativeExitCode = $global:LASTEXITCODE
    $status = if ($null -ne $nativeExitCode) { $nativeExitCode } elseif ($success) { 0 } else { 1 }
    $global:LASTEXITCODE = $null
    $osc = $global:__persephoneOsc
    $bel = $global:__persephoneBel
    # The initial prompt emits only A; every later prompt reports the finished command with D first.
    if ($global:__persephoneFirstPrompt) { $global:__persephoneFirstPrompt = $false }
    else { [Console]::Write("${osc}D;$status$bel") }
    [Console]::Write("${osc}A$bel")
    $text = if ($global:__persephonePreviousPrompt) { & $global:__persephonePreviousPrompt }
    else { "PS $($executionContext.SessionState.Path.CurrentLocation)> " }
    # B goes at the end of the returned prompt text, so it follows the rendered prompt.
    "$text${osc}B$bel"
}
if (Get-Module -ListAvailable PSReadLine) {
    Import-Module PSReadLine -ErrorAction SilentlyContinue
    if (Get-Module PSReadLine) {
        Set-PSReadLineKeyHandler -Key Enter -ScriptBlock {
            [Console]::Write($global:__persephoneOsc + "C" + $global:__persephoneBel)
            [Microsoft.PowerShell.PSConsoleReadLine]::AcceptLine()
        }
    }
}
