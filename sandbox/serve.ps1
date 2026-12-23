param(
    [ValidateSet('Start','Status','Stop','Pair','Open','Run','Watch','AgentsOn','AgentsOff')][string]$Action = 'Status',
    [string]$Release = "$env:LOCALAPPDATA\Programs\T3WorkerSandbox\releases\0.1.16-r3",
    [string]$ProfileDir = "$HOME\.t3-mxc",
    [ValidateRange(1024,65535)][int]$Port = 37731,
    [switch]$RequireCurrent
)
$ErrorActionPreference = 'Stop'
if ($Action -in 'AgentsOn','AgentsOff','Status') {
    $policyDir = "$ProfileDir\userdata\poteto-mxc"
    if (!(Test-Path -LiteralPath "$policyDir\protected-only" -PathType Leaf)) {
        throw 'Expected a dedicated worker profile'
    }
    $path = "$policyDir\policy.json"
    if (!(Test-Path -LiteralPath $path -PathType Leaf)) {
        if ($Action -ne 'Status') { throw "Missing policy.json at $path" }
        $settings = [System.Text.Json.Nodes.JsonObject]::new()
    } else {
        $json = [IO.File]::ReadAllText($path)
        try { $settings = [System.Text.Json.Nodes.JsonNode]::Parse($json) }
        catch { throw "Invalid policy.json at $path. Expected a JSON object." }
        if ($settings -isnot [System.Text.Json.Nodes.JsonObject]) {
            throw "Invalid policy.json at $path. Expected a JSON object."
        }
    }
    if ($Action -ne 'Status') {
        $settings['agentThreads'] = [System.Text.Json.Nodes.JsonValue]::Create([bool]($Action -eq 'AgentsOn'))
        $temp = "$path.$PID.tmp"
        try {
            $options = [System.Text.Json.JsonSerializerOptions]::new()
            $options.WriteIndented = $true
            $options.Encoder = [System.Text.Encodings.Web.JavaScriptEncoder]::UnsafeRelaxedJsonEscaping
            [IO.File]::WriteAllText($temp, $settings.ToJsonString($options))
            [IO.File]::Move($temp, $path, $true)
        } finally {
            [IO.File]::Delete($temp)
        }
    }
    if ($settings['agentThreads'] -and $settings['agentThreads'].ToJsonString() -ceq 'true') {
        'Agent threads allowed'
    } else {
        'Agent threads disabled'
    }
    if ($Action -ne 'Status') { return }
}
if ($Action -eq 'Run') {
    # Keep retry behavior identical for user sign-in and on-demand task starts.
    foreach ($delay in 0, 5, 15, 60) {
        if ($delay) { Start-Sleep -Seconds $delay }
        & "$PSHOME\pwsh.exe" -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -File $PSCommandPath Watch -Release $Release -ProfileDir $ProfileDir -Port $Port
        if ($LASTEXITCODE -eq 0) { exit 0 }
    }
    exit 1
}
$node = (Resolve-Path -LiteralPath "$Release\bin\node.exe").Path
$server = (Resolve-Path -LiteralPath "$Release\server\dist\bin.mjs").Path
$preload = ([uri](Resolve-Path -LiteralPath "$Release\sandbox\preload.mjs").Path).AbsoluteUri
$state = "$ProfileDir\worker-service.json"
function Set-WorkerState($process, [bool]$requestedStop) {
    $record = @{
        processId = $process.Id
        started = $process.StartTime.ToUniversalTime().Ticks.ToString()
        port = $Port
        requestedStop = $requestedStop
    }
    $temp = "$state.$PID.tmp"
    $record | ConvertTo-Json | Set-Content -LiteralPath $temp
    [IO.File]::Move($temp, $state, $true)
}
function Get-WorkerServer {
    if (Test-Path -LiteralPath $state) {
        $record = Get-Content -LiteralPath $state -Raw | ConvertFrom-Json
        $proc = Get-Process -Id $record.processId -ErrorAction SilentlyContinue
        if ($proc -and $proc.StartTime.ToUniversalTime().Ticks.ToString() -eq $record.started) {
            if ($record.port -ne $Port) { throw 'Release or port mismatch' }
            if ($proc.Path -ne $node) {
                $base = [regex]::Escape("$env:LOCALAPPDATA\Programs\T3WorkerSandbox\releases\")
                if ($RequireCurrent -or $Action -notin 'Status','Stop','Pair','Open','Start' -or
                    $proc.Path -notmatch ("^" + $base + '(0\.1\.16-r5|pstack-[a-f0-9]{16})\\bin\\node\.exe$')) {
                    throw 'Release or port mismatch'
                }
                Write-Warning 'The previous backend is still serving this login. The next login starts the new release.'
            }
            return $proc
        }
    }
}
function Exit-WorkerTask {
    $record = Get-Content -LiteralPath $state -Raw | ConvertFrom-Json
    if ($record.started -ne $started -or $record.requestedStop) { exit 0 }
    "$(Get-Date -AsUTC -Format o) Server exited with code $($running.ExitCode)" | Add-Content "$ProfileDir\worker-startup.log"
    exit 1
}
function Test-WorkerReady($process) {
    if ($Action -eq 'Watch' -and $process.HasExited) { Exit-WorkerTask }
    if ($process.HasExited) { throw 'Server exited. Check private startup logs.' }
    $sockets = @(Get-NetTCPConnection -State Listen -OwningProcess $process.Id -LocalPort $Port -ErrorAction SilentlyContinue)
    if (!$sockets.Count) { return $false }
    if ($sockets.Count -ne 1 -or $sockets[0].LocalAddress -ne '127.0.0.1') { throw 'Unexpected listen address' }
    $resp = Invoke-WebRequest "http://127.0.0.1:$Port/" -TimeoutSec 8 -NoProxy -SkipHttpErrorCheck
    return $resp.StatusCode -eq 200 -and $resp.Content -match '<html'
}
$running = Get-WorkerServer
if ($Action -eq 'Stop') {
    if ($running) {
        Set-WorkerState $running $true
        Stop-Process -InputObject $running
        $running.WaitForExit()
    }
    return
}
if (!(Test-Path -LiteralPath "$ProfileDir\userdata\poteto-mxc\protected-only" -PathType Leaf)) {
    throw 'Expected a dedicated worker profile'
}
if ($Action -in 'Start','Pair','Open','Watch') {
    $policy = Get-Content "$ProfileDir\userdata\poteto-mxc\policy.json" -Raw | ConvertFrom-Json
    if ($policy.enabled -ne $true -or !$policy.providers) { throw 'Missing worker policy' }
}
$launch = !$running -and $Action -ne 'Status'
if ($launch) {
    if (Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue) { throw 'Port occupied' }
    # Run this launcher in a dedicated PowerShell process.
    Get-ChildItem Env: | Where-Object Name -Match '^(T3CODE_|T3_MXC_|CODEX_|CLAUDE|ANTHROPIC_|OPENAI_|GEMINI_|GOOGLE_|NODE_OPTIONS|ANTIGRAVITY_|VITE_)' |
        ForEach-Object { Remove-Item -LiteralPath "Env:$($_.Name)" }
    $env:T3CODE_HOME = $ProfileDir
    $env:T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD = 'false'
    $env:T3_MXC_SERVER_ROOT = "$Release\server"
    # MXC holds two libuv threads per command across uncapped chats. Leave half the pool free at 16 commands.
    $env:UV_THREADPOOL_SIZE = '64'
    $env:PATH = "$(Split-Path $node);$env:PATH"
    $argsList = @('--import', $preload, ('"' + $server + '"'), '--host','127.0.0.1','--port', $Port, '--no-browser')
    $log = Join-Path $ProfileDir ("worker-" + [guid]::NewGuid())
    $running = Start-Process -WindowStyle Hidden -FilePath $node -ArgumentList $argsList -WorkingDirectory $ProfileDir -PassThru -RedirectStandardOutput "$log.log" -RedirectStandardError "$log.err"
    Set-WorkerState $running $false
}
if ($Action -eq 'Watch') { $started = $running.StartTime.ToUniversalTime().Ticks.ToString() }
if ($launch -or $Action -eq 'Watch') {
    $deadline = [DateTime]::UtcNow.AddMinutes(2)
    do {
        Start-Sleep -Milliseconds 600
        if (Test-WorkerReady $running) { break }
    } while ([DateTime]::UtcNow -lt $deadline)
    if (!(Test-WorkerReady $running)) { throw 'Worker server startup timed out' }
    if ($policy.providers.antigravity.verified) {
        # At sign-in the local server can be ready before Google is reachable.
        $delays = if ($Action -eq 'Watch') { 0, 10, 30, 60, 120 } else { 0 }
        foreach ($delay in $delays) {
            if ($delay -and $running.WaitForExit($delay * 1000)) { break }
            try {
                $inventory = & "$PSScriptRoot\catalog.ps1" -ProfileDir $ProfileDir -RefreshAntigravity | ConvertFrom-Json
                if ($inventory | Where-Object { $_.driver -eq 'antigravity' -and $_.status -eq 'authenticated' -and $_.models.Count }) { break }
                throw 'Antigravity has no authenticated models. Inspect the provider sign-in.'
            } catch {
                if ($Action -ne 'Watch') {
                    Write-Warning 'Antigravity models are unavailable. Check provider sign-in and connectivity.'
                    break
                }
                "$(Get-Date -AsUTC -Format o) Antigravity refresh unavailable" | Add-Content "$ProfileDir\worker-startup.log"
            }
        }
    }
}
if ($Action -eq 'Watch') {
    $running.WaitForExit()
    Exit-WorkerTask
}
if (!$running -or !(Test-WorkerReady $running)) { throw 'Worker server is offline' }
"Ready on http://127.0.0.1:$Port/ (PID $($running.Id))"
if ($Action -in 'Pair','Open') {
    $app = "$env:LOCALAPPDATA\Programs\t3code\T3 Code (Beta).exe"
    $handler = (Get-Item 'Registry::HKEY_CLASSES_ROOT\t3code\shell\open\command').GetValue('')
    if ($handler -ne ('"' + $app + '" "%1"')) { throw 'Unexpected T3 desktop handler' }
    $base = "http://127.0.0.1:$Port"
    $link = & "$HOME\.t3\bin\t3.cmd" auth pairing create --base-dir $ProfileDir --base-url $base --json --ttl 10m --label "Local worker sandbox" --scope orchestration:read --scope orchestration:operate --scope filesystem:read | ConvertFrom-Json
    if ($LASTEXITCODE -or !$link.pairUrl.StartsWith("$base/pair#token=")) { throw 'Pairing unavailable' }
    if ($Action -eq 'Open') {
        Start-Process -FilePath $link.pairUrl
        return
    }
    $uri = 't3code://pair?pairingUrl=' + [uri]::EscapeDataString($link.pairUrl)
    Start-Process -WindowStyle Hidden -FilePath $app -ArgumentList $uri
}
