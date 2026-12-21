param([string]$Ops, [string]$OutputDir)
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion -lt [version]'7.5') { throw 'PowerShell 7.5 or newer is required.' }
$shell = New-Object -ComObject WScript.Shell
foreach ($action in 'Pair', 'Open', 'Start') {
    $shortcut = $shell.CreateShortcut((Join-Path $OutputDir "T3 Worker Sandbox - $action.lnk"))
    $shortcut.TargetPath = "$PSHOME\pwsh.exe"
    $shortcut.Arguments = '-NoProfile -WindowStyle Hidden -File "' + $Ops + '\serve.ps1" ' + $action
    $shortcut.WorkingDirectory = $Ops
    $shortcut.Save()
}
