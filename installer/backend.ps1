param([Parameter(Mandatory)][ValidateSet('Preflight','Isolated','Start')][string]$Action)
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion -lt [version]'7.5') { throw 'Install PowerShell 7.5 or newer.' }
$ops = "$env:LOCALAPPDATA\Programs\T3WorkerSandbox\ops"
$login = "$PSScriptRoot\..\ops\login-task.ps1"
$name = 'T3 Worker Sandbox'
$state = "$HOME\.t3-mxc\worker-service.json"
$live = $null
$busy = "Finish active assignments and close T3 Code. Run pwsh -NoProfile -File `"$ops\serve.ps1`" Stop with the old launcher. Wait for the login task to stop, then retry setup."
if (Test-Path -LiteralPath $state) {
    $record = Get-Content -LiteralPath $state -Raw | ConvertFrom-Json
    $worker = Get-Process -Id $record.processId -ErrorAction SilentlyContinue
    if ($worker -and $worker.StartTime.ToUniversalTime().Ticks.ToString() -eq $record.started) {
        $base = [regex]::Escape("$env:LOCALAPPDATA\Programs\T3WorkerSandbox\releases\")
        if ($Action -ne 'Preflight' -or $record.requestedStop -ne $false -or $record.port -ne 37731 -or
            $worker.Path -notmatch ("^" + $base + '(0\.1\.16-r5|pstack-[a-f0-9]{16})\\bin\\node\.exe$')) {
            throw "The protected backend is running. $busy"
        }
        $live = $worker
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
    if ($live -and $existing.State -eq 'Running') {
        $listeners = @(Get-NetTCPConnection -State Listen | Where-Object LocalPort -eq 37731)
        if ($listeners.Count -eq 1 -and $listeners[0].OwningProcess -eq $live.Id -and
            $listeners[0].LocalAddress -eq '127.0.0.1' -and
            (Test-Path -LiteralPath "$HOME\.t3-mxc\userdata\poteto-mxc\protected-only" -PathType Leaf)) {
            'StageOnLogin'
            return
        }
    }
    if ($existing.State -in 'Running','Queued') { throw "The login task is active. $busy" }
}
if ($live) { throw "The protected backend is running. $busy" }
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
                & "$ops\serve.ps1" Status -RequireCurrent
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
