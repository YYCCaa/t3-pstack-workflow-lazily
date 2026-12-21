param([ValidateSet('Install','Status','Remove')][string]$Action = 'Status')
$ErrorActionPreference = 'Stop'
$name = 'T3 Worker Sandbox'
$ops = "$env:LOCALAPPDATA\Programs\T3WorkerSandbox\ops"
$launcher = Join-Path $ops 'serve.ps1'
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$pwsh = (Get-Command pwsh.exe -CommandType Application | Select-Object -First 1).Source
$arguments = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -File "' + $launcher + '" Run'
$existing = Get-ScheduledTask -TaskPath '\' | Where-Object TaskName -eq $name
if ($existing) {
    $owner = $existing.Principal.UserId
    if ($owner -notlike 'S-1-*') {
        $owner = ([Security.Principal.NTAccount]::new($owner)).Translate([Security.Principal.SecurityIdentifier]).Value
    }
    if ($owner -ne $user.User.Value -or $existing.Actions.Count -ne 1 -or
        $existing.Actions[0].Execute -ne $pwsh -or $existing.Actions[0].Arguments -ne $arguments) {
        throw 'A different task already uses this name. No changes were made.'
    }
}
if ($Action -eq 'Remove') {
    if ($existing) {
        if ($existing.State -in 'Running','Queued') { throw 'Stop the sandbox before removing its login task.' }
        Unregister-ScheduledTask -TaskName $name -TaskPath '\' -Confirm:$false
    }
    return
}
if ($Action -eq 'Install') {
    foreach ($file in $launcher, "$ops\catalog.ps1", "$HOME\.t3-mxc\userdata\poteto-mxc\protected-only") {
        if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Required file missing at $file" }
    }
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
    if (!$existing) {
        $task = @{
            TaskName = $name
            TaskPath = '\'
            Action = New-ScheduledTaskAction -Execute $pwsh -Argument $arguments -WorkingDirectory $ops
            Trigger = New-ScheduledTaskTrigger -AtLogOn -User $user.Name
            Principal = New-ScheduledTaskPrincipal -UserId $user.Name -LogonType Interactive -RunLevel Limited
            Settings = $settings
            Description = 'Run the local protected T3 backend while this user is signed in.'
        }
        Register-ScheduledTask @task | Out-Null
    } elseif ($existing.State -eq 'Disabled') {
        Enable-ScheduledTask -TaskName $name -TaskPath '\' | Out-Null
    }
    if ($existing.State -ne 'Running') { Start-ScheduledTask -TaskName $name -TaskPath '\' }
}
Get-ScheduledTask -TaskName $name -TaskPath '\' | Select-Object TaskName,State,
    @{Name='LogonUser';Expression={$_.Triggers[0].UserId}},
    @{Name='MultipleInstances';Expression={$_.Settings.MultipleInstances}}
