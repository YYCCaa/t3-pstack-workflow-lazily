param([Parameter(Mandatory)][ValidateSet('Preflight','Isolated','Start')][string]$Action)
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion -lt [version]'7.5') { throw 'Install PowerShell 7.5 or newer.' }
$ops = "$env:LOCALAPPDATA\Programs\T3WorkerSandbox\ops"
$login = "$PSScriptRoot\..\ops\login-task.ps1"
$name = 'T3 Worker Sandbox'
$state = "$HOME\.t3-mxc\worker-service.json"
$busy = "Finish active assignments and close T3 Code. Run pwsh -NoProfile -File `"$ops\serve.ps1`" Stop with the old launcher. Wait for the login task to stop, then retry setup."
if (Test-Path -LiteralPath $state) {
    $record = Get-Content -LiteralPath $state -Raw | ConvertFrom-Json
    $worker = Get-Process -Id $record.processId -ErrorAction SilentlyContinue
    if ($worker -and $worker.StartTime.ToUniversalTime().Ticks.ToString() -eq $record.started) {
        throw "The protected backend is running. $busy"
    }
}
if ($Action -ne 'Start') {
    $git = 'C:\Program Files\Git\mingw64\bin\git.exe'
    if (!(Test-Path -LiteralPath $git -PathType Leaf)) { throw "Install Git for Windows at $git." }
    & $git --version | Out-Null
    if ($LASTEXITCODE) { throw "Check Git for Windows at $git." }
}
if ($Action -eq 'Isolated') { return }

$existing = Get-ScheduledTask -TaskPath '\' | Where-Object TaskName -eq $name
if ($existing) {
    & $login Status | Out-Null
    if ($existing.State -in 'Running','Queued') { throw "The login task is active. $busy" }
}
if (Get-NetTCPConnection -State Listen | Where-Object LocalPort -eq 37731) {
    throw "Port 37731 is in use. Check the listener before retrying setup. $busy"
}
if ($Action -eq 'Preflight') { return }

try {
    & $login Install | Out-Null
    $deadline = [DateTime]::UtcNow.AddMinutes(2)
    do {
        Start-Sleep -Milliseconds 600
        $task = Get-ScheduledTask -TaskPath '\' -TaskName $name
        if ($task.State -eq 'Running') {
            try {
                & "$ops\serve.ps1" Status
                return
            } catch { $reason = $_.Exception.Message }
        } else {
            $reason = "Task state is $($task.State)"
            if ($task.State -ne 'Queued') { break }
        }
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "The protected backend did not become ready. $reason. Check the private logs in $HOME\.t3-mxc."
} catch {
    try {
        if (!$existing) { & $login Remove }
        elseif ($existing.State -eq 'Disabled') {
            Disable-ScheduledTask -TaskPath '\' -TaskName $name | Out-Null
        }
    } catch {
        Write-Warning "Could not restore the login task. Check $name in Task Scheduler. No process was stopped."
    }
    throw
}
