#!/usr/bin/env powershell
#
# Launch smoke test for the Windows build: install it the way a user does,
# start it with the local-server ports already taken (as when Warp or Rook is
# open), and fail unless it is still running after a while and its log holds
# no panic.

Param (
    # The installer bundle.ps1 built.
    [Parameter(Mandatory = $true)]
    [String]$INSTALLER,
    # How long the app must stay up.
    [Int]$SECONDS_ALIVE = 20
)

$ErrorActionPreference = 'Stop'

$installer = (Resolve-Path $INSTALLER).Path
$installDir = Join-Path $env:RUNNER_TEMP 'polaris-terminal-smoke'
$dataRoot = Join-Path $env:LOCALAPPDATA 'polaris'

Write-Output "Installing $installer into $installDir"
# Not -Wait: that waits for every process the installer starts too, and its
# post-install launch keeps the app running, so the step never ended.
$setup = Start-Process -FilePath $installer -PassThru -ArgumentList @(
    '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/CURRENTUSER', "/DIR=$installDir"
)
if (-not $setup.WaitForExit(600000)) { $setup.Kill(); throw 'Installer did not finish within 10 minutes' }
if ($setup.ExitCode -ne 0) { throw "Installer exited with $($setup.ExitCode)" }

$exe = Get-ChildItem -Path $installDir -Filter '*.exe' |
    Where-Object { $_.Name -notmatch '^unins' -and $_.Name -ne 'OpenConsole.exe' } |
    Select-Object -First 1
if (-not $exe) { throw "No app executable found in $installDir" }

# The installer's post-install launch runs in silent mode too; start from a
# clean slate so the process under test is the one started below.
Get-Process -Name $exe.BaseName -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 2

# Hold the ports another fork of upstream holds (9277-9282) and this app's own
# preferred range (9377-9382), so the local server has to fall back.
$held = @()
foreach ($port in @(9277..9282) + @(9377..9382)) {
    $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $port)
    try { $listener.Start(); $held += $listener } catch { Write-Output "Port $port already taken" }
}
$heldPorts = $held | ForEach-Object { $_.LocalEndpoint.Port }
Write-Output "Holding ports: $($heldPorts -join ', ')"

$started = Get-Date
# The app logs to stderr instead of its log file whenever CI is set
# (crates/pterm_logging/src/native.rs, use_logfile), so under Actions no log
# would ever appear. A person's machine has no CI variable; launch it the same.
Remove-Item Env:CI -ErrorAction SilentlyContinue
Write-Output "Starting $($exe.FullName)"
$app = Start-Process -FilePath $exe.FullName -PassThru
Start-Sleep -Seconds $SECONDS_ALIVE

$failures = @()
$app.Refresh()
if ($app.HasExited) { $failures += "The app exited within $SECONDS_ALIVE s (exit code $($app.ExitCode))" }

$logs = Get-ChildItem -Path $dataRoot -Recurse -Filter '*.log' -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTime -ge $started.AddSeconds(-5) }
if (-not $logs) { $failures += "No log written under $dataRoot since launch" }

foreach ($log in $logs) {
    Write-Output "::group::$($log.FullName)"
    Get-Content -Path $log.FullName -Tail 200
    Write-Output '::endgroup::'
    $text = Get-Content -Path $log.FullName -Raw
    if ($text -match 'panicked at') { $failures += "$($log.Name) records a panic" }
    $bound = [regex]::Matches($text, 'Local HTTP server listening on 127\.0\.0\.1:(\d+)') |
        Select-Object -Last 1
    if ($bound) {
        $port = [int]$bound.Groups[1].Value
        Write-Output "Local server bound $port"
        if ($heldPorts -contains $port) { $failures += "Local server reports a port that was held: $port" }
    }
}
if ($logs -and -not ($logs | Where-Object { (Get-Content -Path $_.FullName -Raw) -match 'Local HTTP server listening on' })) {
    $failures += 'The local server never reported a port; the fallback did not bind'
}

if (-not $app.HasExited) { Stop-Process -Id $app.Id -Force }
Get-Process -Name $exe.BaseName -ErrorAction SilentlyContinue | Stop-Process -Force
$held | ForEach-Object { $_.Stop() }

if ($failures) {
    $failures | ForEach-Object { Write-Output "::error::$_" }
    exit 1
}
Write-Output "Stayed up $SECONDS_ALIVE s with no panic"
