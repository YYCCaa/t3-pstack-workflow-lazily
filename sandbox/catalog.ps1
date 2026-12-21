param([string]$ProfileDir = "$HOME\.t3-mxc", [switch]$RefreshAntigravity)
$ErrorActionPreference = 'Stop'
$runtime = Get-Content -LiteralPath "$ProfileDir\userdata\server-runtime.json" -Raw | ConvertFrom-Json
if ($runtime.origin -notmatch '^http://127\.0\.0\.1:[0-9]+$') { throw 'Expected local T3 runtime' }
$socket = [System.Net.WebSockets.ClientWebSocket]::new()
$timeout = [Threading.CancellationTokenSource]::new(25000)
try {
    $bearer = & "$HOME\.t3\bin\t3.cmd" auth session issue --scope orchestration:read --ttl 30s --base-dir $ProfileDir --token-only
    if ($LASTEXITCODE -or !$bearer) { throw 'Could not authorize read-only T3 catalog check' }
    $socket.Options.SetRequestHeader('Authorization', "Bearer $bearer")
    $url = ($runtime.origin -replace '^http','ws') + '/ws?orchestrationProtocol=2'
    $socket.ConnectAsync($url,$timeout.Token).GetAwaiter().GetResult() | Out-Null
    $payload = '{"_tag":"Request","id":"1","tag":"server.getConfig","headers":[],"payload":{}}'
    if ($RefreshAntigravity) {
        $payload = '{"_tag":"Request","id":"1","tag":"server.refreshProviders","headers":[],"payload":{"instanceId":"antigravity","refreshModels":true}}'
    }
    $request = [ArraySegment[byte]]::new([Text.Encoding]::UTF8.GetBytes($payload))
    $socket.SendAsync($request,'Text',$true,$timeout.Token).GetAwaiter().GetResult() | Out-Null
    $buf = [ArraySegment[byte]]::new([byte[]]::new(65536))
    do {
        $msg = [IO.MemoryStream]::new()
        do {
            $frame = $socket.ReceiveAsync($buf,$timeout.Token).GetAwaiter().GetResult()
            if ($frame.MessageType -eq 'Close' -or $msg.Length -gt 16777216) { throw 'Invalid catalog response' }
            $msg.Write($buf.Array,0,$frame.Count)
        } until ($frame.EndOfMessage)
        $reply = [Text.Encoding]::UTF8.GetString($msg.ToArray()) | ConvertFrom-Json -AsHashtable -DateKind String
        $msg.Dispose()
    } until ($reply._tag -eq 'Exit')
    if ($reply.exit._tag -ne 'Success') { throw 'T3 catalog request denied' }
    $catalog = foreach ($p in $reply.exit.value.providers) {
        if ($p.enabled -and $p.driver -in 'codex','antigravity','claudeAgent') {
            [ordered]@{
                instance = $p.instanceId
                driver = $p.driver
                status = $p.auth.status
                method = $p.auth.type
                models = @($p.models | Where-Object { !$_.isCustom } | ForEach-Object slug)
            }
        }
    }
    ConvertTo-Json -InputObject @($catalog) -Depth 4
} finally {
    $socket.Dispose()
    $timeout.Dispose()
}
