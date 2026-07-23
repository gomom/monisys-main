# Stops the agent started by run.ps1. Sends Ctrl+Break-equivalent via
# CloseMainWindow first (agent has no window, so we fall back to Stop-Process);
# note this means the finally-block flush that Linux/macOS get via SIGINT does
# NOT run here — a plain Stop-Process is a hard kill on Windows. Any events
# queued at the moment of stop may be lost; this matches send_interval (default
# 15s), so at most ~15s of low-traffic events are at risk.

Set-Location -Path $PSScriptRoot
$PidFile = Join-Path $PSScriptRoot "agent.pid"

if (-not (Test-Path $PidFile)) {
    Write-Host "No agent.pid found — is the agent running via run.ps1?"
    exit 1
}

$targetPid = Get-Content $PidFile -ErrorAction SilentlyContinue
if ($targetPid -and (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) {
    Stop-Process -Id $targetPid -Force
    Write-Host "Stopped PID $targetPid."
} else {
    Write-Host "PID $targetPid not running."
}
Remove-Item $PidFile -ErrorAction SilentlyContinue
