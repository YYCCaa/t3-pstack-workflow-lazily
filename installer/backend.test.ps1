param([Parameter(Mandatory)][string]$Release)
$ErrorActionPreference = 'Stop'
if (!(Test-Path -LiteralPath "$HOME\isolated-test")) { throw 'Expected isolated home' }
$env:LOCALAPPDATA = "$HOME\backend-test"
$root = "$env:LOCALAPPDATA\Programs\T3WorkerSandbox"
$setup = "$root\installer\backend.ps1"
New-Item -ItemType Directory -Path "$root\installer", "$root\ops" | Out-Null
Copy-Item -LiteralPath "$Release\installer\backend.ps1" -Destination $setup

function Get-ScheduledTask {
    if ($fixture.state) { [pscustomobject]@{ TaskName = 'T3 Worker Sandbox'; State = $fixture.state } }
}
function Disable-ScheduledTask { $fixture.state = 'Disabled' }
function Get-NetTCPConnection {
    param($OwningProcess)
    if ($fixture.listener) { return $fixture.listener }
    if ($fixture.busy) { [pscustomobject]@{ LocalPort = 37731 } }
    if ($OwningProcess -eq $PID) { [pscustomobject]@{ LocalAddress = '127.0.0.1' } }
}
function Start-Sleep {}
@'
switch ($args[0]) {
    'Status' { return }
    'Install' { $fixture.state = 'Running' }
    'Remove' { $fixture.state = $null }
    default { throw 'Unexpected login action' }
}
'@ | Set-Content -LiteralPath "$root\ops\login-task.ps1"
@'
if ($args[0] -ne 'Status') { throw 'Unexpected launcher action' }
$fixture.probes++
if ($fixture.fail) { $fixture.state = 'Ready'; throw 'Server exited' }
if ($fixture.probes -eq 1) { throw 'Starting' }
'Ready on loopback'
'@ | Set-Content -LiteralPath "$root\ops\serve.ps1"

function Assert-Rejected($action, $expected) {
    try { & $setup $action }
    catch {
        if ($_.Exception.Message -notmatch $expected) { throw }
        return
    }
    throw "Unexpected success in $action"
}
foreach ($state in 'Running','Queued') {
    $fixture = @{ state = $state }
    Assert-Rejected Preflight 'login task is active'
}
$fixture = @{ state = 'Running'; listener = @{ LocalPort = 37731; LocalAddress = '127.0.0.1'; OwningProcess = 123 } }
$service = "$HOME\.t3-mxc\worker-service.json"
$originalState = Get-Content -LiteralPath $service -Raw
function Get-Process {
    [pscustomobject]@{ Id = 123; Path = "$root\releases\0.1.16-r5\bin\node.exe"; StartTime = $started }
}
$started = Get-Date
try {
    @{ processId = 123; started = $started.ToUniversalTime().Ticks.ToString(); port = 37731; requestedStop = $false } |
        ConvertTo-Json | Set-Content -LiteralPath $service
    if ((& $setup Preflight) -ne 'StageOnLogin') { throw 'Expected a live upgrade without interruption' }
    $fixture.listener.OwningProcess = 124
    Assert-Rejected Preflight 'login task is active'
    $fixture.listener.OwningProcess = 123
    $fixture.listener.LocalAddress = '0.0.0.0'
    Assert-Rejected Preflight 'login task is active'
    Write-Output 'Existing signed-in backend checked without stopping it.'
} finally {
    Remove-Item Function:Get-Process
    Set-Content -LiteralPath $service -Value $originalState -NoNewline
}
$fixture = @{ busy = $true }
Assert-Rejected Preflight 'Port 37731'
foreach ($state in $null,'Ready','Disabled') {
    $fixture = @{ state = $state; fail = $true; probes = 0 }
    Assert-Rejected Start 'did not become ready'
    if ($fixture.state -ne $state) { throw 'Failed to restore login task' }
}
$fixture = @{ probes = 0 }
& $setup Preflight
if ((& $setup Start) -ne 'Ready on loopback') { throw 'Missing readiness check' }
Write-Output 'Task preflight, startup and rollback fixtures passed.'

Copy-Item -LiteralPath "$Release\ops\serve.ps1" -Destination "$root\ops"
@'
'[{"driver":"antigravity","status":"unauthenticated","models":[]}]'
'@ | Set-Content "$root\ops\catalog.ps1"
function Start-Process { Get-Process -Id $PID }
function Invoke-WebRequest { [pscustomobject]@{ StatusCode = 200; Content = '<html>' } }
$ready = & "$root\ops\serve.ps1" Start -Release $Release
if ($ready -notlike 'Ready on http://127.0.0.1:*' -or !$ready) { throw 'Sign-out blocked startup' }
Write-Output 'Startup without an Antigravity sign-in passed.'
